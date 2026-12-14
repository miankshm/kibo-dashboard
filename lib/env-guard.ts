// Fail-closed environment/database guard. Pure TypeScript, no imports, so Node can run it directly.

export type AppEnv = 'production' | 'development'
export type DatabasePurpose = 'application' | 'migration'

export type EnvSource = Record<string, string | undefined>

export type GuardedEnvironment = {
  appEnv: AppEnv
  // Normalized hostname only; never the full URL.
  dbHost: string
}

export class EnvGuardError extends Error {
  readonly rule: string
  readonly host: string | null

  constructor(rule: string, message: string, host: string | null = null) {
    super(`[env-guard ${rule}] ${message}${host ? ` (host: ${host})` : ''}`)
    this.name = 'EnvGuardError'
    this.rule = rule
    this.host = host
  }
}

export const DB_TAG_QUERY = "select current_setting('app.db_env_tag', true) as tag"

const APP_ENVS: readonly string[] = ['production', 'development']

export function isBuildPhase(env: EnvSource): boolean {
  return env.NEXT_PHASE === 'phase-production-build'
}

export const BUILD_DB_BLOCKED_MESSAGE = 'Database access is blocked during the Next.js build.'

export function clearLegacyGlobalSql(env: EnvSource, target: { sql?: unknown }): void {
  if (env.NODE_ENV !== 'production' && Object.prototype.hasOwnProperty.call(target, 'sql')) {
    delete target.sql
  }
}

export function getDevelopmentClient<T>(
  registry: { guardedSql?: T; guardedSqlUrl?: string },
  databaseUrl: string,
  create: () => T,
): T {
  if (registry.guardedSql) {
    if (registry.guardedSqlUrl !== databaseUrl) {
      throw new EnvGuardError('R6', 'Development database URL changed; restart the process.')
    }
    return registry.guardedSql
  }
  const client = create()
  registry.guardedSql = client
  registry.guardedSqlUrl = databaseUrl
  return client
}

export function createBuildDbBlocker<T extends object>(): T {
  return new Proxy(Object.create(null) as T, {
    get() {
      throw new Error(BUILD_DB_BLOCKED_MESSAGE)
    },
    set() {
      throw new Error(BUILD_DB_BLOCKED_MESSAGE)
    },
    apply() {
      throw new Error(BUILD_DB_BLOCKED_MESSAGE)
    },
  })
}

export function initializeDatabase<T>(
  env: EnvSource,
  factories: {
    buildBlocked(): T
    production(databaseUrl: string): T | null
    development(databaseUrl: string, dbHost: string): T | null
  },
): T | null {
  if (isBuildPhase(env)) {
    return factories.buildBlocked()
  }

  const { appEnv, dbHost, databaseUrl } = resolveDatabaseEnvironment(env)

  return appEnv === 'development'
    ? factories.development(databaseUrl, dbHost)
    : factories.production(databaseUrl)
}

function clean(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null
  }

  let value = raw.trim()
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim()
  }

  return value || null
}

export { clean as readEnvValue }

// Lowercases and drops the Neon "-pooler" suffix so pooled and direct endpoints compare equal.
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '').replace(/^([^.]+?)-pooler(?=\.|$)/, '$1')
}

function parseDatabaseHost(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    const hostname = url.hostname
    return (url.protocol === 'postgres:' || url.protocol === 'postgresql:') && hostname && !hostname.includes(',')
      ? normalizeHost(hostname)
      : null
  } catch {
    // The parser error can echo the input, so it is intentionally dropped.
    return null
  }
}

function parseProdHost(raw: string): string | null {
  if (/[\s/:@?#]/.test(raw)) {
    return null
  }

  return normalizeHost(raw)
}

function validateDevelopmentUrl(rawUrl: string): void {
  try {
    decodeURIComponent(rawUrl)
    const authority = /^postgres(?:ql)?:\/\/([^/?#]*)/i.exec(rawUrl)?.[1]
    if (!authority || (authority.match(/@/g)?.length ?? 0) > 1) throw new Error()
    const rawHost = authority.slice(authority.lastIndexOf('@') + 1)
    const hostMatch = /^([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.?)(?::([0-9]+))?$/i.exec(rawHost)
    if (!hostMatch) throw new Error()
    const url = new URL(rawUrl)
    if (url.hostname.toLowerCase() !== hostMatch[1].toLowerCase()) throw new Error()
    if (hostMatch[2] && (Number(hostMatch[2]) < 1 || Number(hostMatch[2]) > 65535)) throw new Error()
    if (!url.pathname || url.pathname === '/') throw new Error()
    for (const [key] of url.searchParams) {
      if (key !== 'sslmode') throw new Error()
    }
  } catch {
    throw new EnvGuardError('R2', 'Development DATABASE_URL contains an unsupported host or connection parameter.')
  }
}

// R1-R7. Reads only server environment variables; never request data.
export function resolveDatabaseEnvironment(env: EnvSource, purpose: DatabasePurpose = 'application'): GuardedEnvironment & { databaseUrl: string } {
  const rawAppEnv = clean(env.APP_ENV)
  if (!rawAppEnv) {
    throw new EnvGuardError('R1', 'APP_ENV is not set.')
  }
  if (!APP_ENVS.includes(rawAppEnv)) {
    throw new EnvGuardError('R1', 'APP_ENV must be "production" or "development".')
  }
  const appEnv = rawAppEnv as AppEnv

  const urlName = appEnv === 'production' ? 'DATABASE_URL' : purpose === 'migration' ? 'DEV_MIGRATION_DATABASE_URL' : 'DEV_DATABASE_URL'
  if (appEnv === 'development' && clean(env.DATABASE_URL)) {
    throw new EnvGuardError('R2', 'Production DATABASE_URL must not be present in a Development environment.')
  }
  const databaseUrl = clean(env[urlName])
  const prodHostRaw = clean(env.PROD_DB_HOST)
  const dbEnvTag = clean(env.DB_ENV_TAG)

  if (!databaseUrl) {
    throw new EnvGuardError('R2', `${urlName} is not set.`)
  }
  if (!prodHostRaw) {
    throw new EnvGuardError('R2', 'PROD_DB_HOST is not set.')
  }
  if (!dbEnvTag) {
    throw new EnvGuardError('R2', 'DB_ENV_TAG is not set.')
  }

  if (appEnv === 'development') {
    validateDevelopmentUrl(databaseUrl)
    const expectedRole = purpose === 'migration' ? 'kibo_migrator_login' : 'kibo_app_login'
    let username: string
    try {
      const parsedUrl = new URL(databaseUrl)
      username = decodeURIComponent(parsedUrl.username)
      if (!parsedUrl.password) throw new Error()
    } catch {
      throw new EnvGuardError('R2', 'Development database credentials are missing or invalid.')
    }
    if (username !== expectedRole) {
      throw new EnvGuardError('R2', `Development ${purpose} database role is not permitted.`)
    }
  }

  const dbHost = parseDatabaseHost(databaseUrl)
  if (!dbHost) {
    throw new EnvGuardError('R2', 'DATABASE_URL could not be parsed.')
  }

  const prodHost = parseProdHost(prodHostRaw)
  if (!prodHost) {
    throw new EnvGuardError('R2', 'PROD_DB_HOST must be a bare hostname.')
  }

  if (dbEnvTag !== appEnv) {
    throw new EnvGuardError('R3', 'DB_ENV_TAG does not match APP_ENV.', dbHost)
  }

  const vercelEnv = clean(env.VERCEL_ENV)
  if (vercelEnv) {
    if (vercelEnv === 'production') {
      if (appEnv !== 'production') {
        throw new EnvGuardError('R4', 'VERCEL_ENV=production requires APP_ENV=production.', dbHost)
      }
    } else if (vercelEnv === 'preview' || vercelEnv === 'development') {
      if (appEnv !== 'development') {
        throw new EnvGuardError('R4', `VERCEL_ENV=${vercelEnv} requires APP_ENV=development.`, dbHost)
      }
    } else {
      throw new EnvGuardError('R4', 'VERCEL_ENV has an unrecognized value.', dbHost)
    }
  } else if (appEnv !== 'development') {
    throw new EnvGuardError('R5', 'Outside Vercel only APP_ENV=development is allowed.', dbHost)
  }

  if (appEnv === 'development' && dbHost === prodHost) {
    throw new EnvGuardError('R6', 'Development must not connect to the production database host.', dbHost)
  }
  if (appEnv === 'production' && dbHost !== prodHost) {
    throw new EnvGuardError('R7', 'Production must connect to the PROD_DB_HOST database only.', dbHost)
  }

  return { appEnv, dbHost, databaseUrl }
}

export function validateEnvironment(env: EnvSource, purpose: DatabasePurpose = 'application'): GuardedEnvironment {
  const { appEnv, dbHost } = resolveDatabaseEnvironment(env, purpose)
  return { appEnv, dbHost }
}

// R8. The Development database must declare itself as development.
export function assertDevelopmentDbTag(tag: string | null | undefined, host: string): void {
  if (tag !== 'development') {
    throw new EnvGuardError('R8', 'The database is not tagged app.db_env_tag=development.', host)
  }
}

export function extractDbTag(rows: unknown): string | null {
  if (!Array.isArray(rows) || rows.length === 0) {
    return null
  }

  const tag = (rows[0] as { tag?: unknown } | null)?.tag
  return typeof tag === 'string' && tag ? tag : null
}

// Returns a memoized check. A tag mismatch stays rejected; a failed read is retried on the next call.
export function createDevDbGate(
  readTag: () => Promise<string | null | undefined>,
  host: string,
): () => Promise<void> {
  let pending: Promise<void> | null = null

  return () => {
    if (!pending) {
      pending = readTag()
        .then((tag) => assertDevelopmentDbTag(tag, host))
        .catch((error: unknown) => {
          if (error instanceof EnvGuardError) {
            throw error
          }

          pending = null
          throw new EnvGuardError('R8', 'The database environment tag could not be read.', host)
        })
    }

    return pending
  }
}

export function createAdvisoryDevDbGate(
  readTag: () => Promise<string | null | undefined>,
  host: string,
): () => Promise<void> {
  let started = false
  return () => {
    if (!started) {
      started = true
      void Promise.resolve().then(readTag).then((tag) => assertDevelopmentDbTag(tag, host)).catch(() => {
        console.warn('[env-guard R8] Development database tag could not be verified; access is continuing.')
      })
    }
    return Promise.resolve()
  }
}

// Postgres.js queries are lazy and start on first await, so delaying `then` delays the query itself.
const BLOCKED_QUERY_METHODS = new Set<PropertyKey>([
  'cancel',
  'cursor',
  'describe',
  'execute',
  'forEach',
  'readable',
  'stream',
  'writable',
])

export function gateQuery<T extends object>(query: T, gate: () => Promise<void>): T {
  const pendingQuery = query as T & { then(resolve: (value: unknown) => void, reject: (reason: unknown) => void): unknown }
  const ready = () => gate().then(() => new Promise<unknown>((resolve, reject) => pendingQuery.then(resolve, reject)))
  const proxy = new Proxy(Object.create(null) as T, {
    get(_target, prop) {
      if (prop === 'then') {
        return (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
          ready().then(onFulfilled, onRejected)
      }
      if (prop === 'catch') {
        return (onRejected?: (reason: unknown) => unknown) => ready().catch(onRejected)
      }
      if (prop === 'finally') {
        return (onFinally?: () => void) => ready().finally(onFinally)
      }
      if (BLOCKED_QUERY_METHODS.has(prop)) {
        throw new EnvGuardError('R8', 'This query method is not supported on a guarded client.')
      }

      if (prop === 'simple' || prop === 'raw' || prop === 'values') {
        return (...args: unknown[]) => {
          const method = Reflect.get(query, prop, query) as (...values: unknown[]) => unknown
          const result = method.apply(query, args)
          if (result !== query) {
            throw new EnvGuardError('R8', 'The query method returned an unsupported result.')
          }
          return proxy
        }
      }

      if (typeof prop === 'symbol') {
        return undefined
      }

      throw new EnvGuardError('R8', 'This query property is not supported on a guarded client.')
    },
  })

  return proxy as T
}

// Wraps a postgres.js client so no query, transaction or connection starts before the gate passes.
export function gateClient<T extends object>(client: T, gate: () => Promise<void>, release?: () => void): T {
  let released = false
  const guardedGate = async () => {
    if (released) throw new EnvGuardError('R8', 'The reserved client has been released.')
    await gate()
    if (released) throw new EnvGuardError('R8', 'The reserved client has been released.')
  }
  const methods = client as unknown as Record<string, (...args: unknown[]) => unknown>
  const options = Reflect.get(client, 'options', client) as { parsers?: unknown; serializers?: unknown } | undefined
  const safeOptions = options && { parsers: options.parsers, serializers: options.serializers }
  const invokeQuery = (method: string, args: unknown[]) =>
    gateQuery(methods[method](...args) as object, guardedGate)

  const wrapTransaction = (method: 'begin' | 'savepoint', args: unknown[]) => {
    const callbackIndex = typeof args[0] === 'string' ? 1 : 0
    const callback = args[callbackIndex]
    if (typeof callback !== 'function') {
      throw new EnvGuardError('R8', `Invalid ${method} callback on a guarded client.`)
    }

    const guardedArgs = [...args]
    guardedArgs[callbackIndex] = (transactionClient: object) =>
      callback(gateClient(transactionClient, guardedGate))
    return guardedGate().then(() => methods[method](...guardedArgs))
  }

  const facade = function guardedSqlTag(...args: unknown[]) {
    return gateQuery(Reflect.apply(client as (...values: unknown[]) => object, client, args), guardedGate)
  }

  return new Proxy(facade, {
    apply(_target, _thisArg, args) {
      return gateQuery(Reflect.apply(client as (...values: unknown[]) => object, client, args), guardedGate)
    },
    get(_target, prop) {
      if (prop === 'then') return undefined
      if (prop === 'unsafe' || prop === 'file') {
        return (...args: unknown[]) => invokeQuery(prop, args)
      }
      if (prop === 'largeObject') {
        return () => {
          throw new EnvGuardError('R8', 'largeObject is not supported on a guarded client.')
        }
      }
      if (prop === 'begin') {
        return (...args: unknown[]) => wrapTransaction('begin', args)
      }
      if (prop === 'reserve') {
        return (...args: unknown[]) => guardedGate().then(() => methods.reserve(...args)).then((reserved) => {
          const reservedClient = reserved as { release(): void }
          return gateClient(reservedClient, guardedGate, () => reservedClient.release())
        })
      }
      if (prop === 'release' && release) {
        return () => {
          if (released) return
          released = true
          release()
        }
      }
      if (prop === 'savepoint') {
        return (...args: unknown[]) => wrapTransaction('savepoint', args)
      }
      if (prop === 'listen' || prop === 'notify' || prop === 'subscribe') {
        return (...args: unknown[]) => guardedGate().then(() => methods[prop](...args))
      }
      if (prop === 'end' || prop === 'close') {
        return (...args: unknown[]) => methods[prop](...args)
      }
      if (prop === 'options') return safeOptions
      if (prop === 'parameters' || prop === 'CLOSE' || prop === 'END' || prop === 'PostgresError' || prop === 'types' || prop === 'typed' || prop === 'array' || prop === 'json') {
        return Reflect.get(client, prop, client)
      }

      if (typeof prop === 'symbol') {
        return undefined
      }

      throw new EnvGuardError('R8', `Client property "${prop}" is not supported on a guarded client.`)
    },
  }) as unknown as T
}
