// Fail-closed environment/database guard. Pure TypeScript, no imports, so Node can run it directly.

export type AppEnv = 'production' | 'development'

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

  const { appEnv, dbHost } = validateEnvironment(env)
  const databaseUrl = clean(env.DATABASE_URL)
  if (!databaseUrl) {
    throw new EnvGuardError('R2', 'DATABASE_URL is not set.')
  }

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
    const hostname = new URL(rawUrl).hostname
    return hostname ? normalizeHost(hostname) : null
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

// R1-R7. Reads only server environment variables; never request data.
export function validateEnvironment(env: EnvSource): GuardedEnvironment {
  const rawAppEnv = clean(env.APP_ENV)
  if (!rawAppEnv) {
    throw new EnvGuardError('R1', 'APP_ENV is not set.')
  }
  if (!APP_ENVS.includes(rawAppEnv)) {
    throw new EnvGuardError('R1', 'APP_ENV must be "production" or "development".')
  }
  const appEnv = rawAppEnv as AppEnv

  const databaseUrl = clean(env.DATABASE_URL)
  const prodHostRaw = clean(env.PROD_DB_HOST)
  const dbEnvTag = clean(env.DB_ENV_TAG)

  if (!databaseUrl) {
    throw new EnvGuardError('R2', 'DATABASE_URL is not set.')
  }
  if (!prodHostRaw) {
    throw new EnvGuardError('R2', 'PROD_DB_HOST is not set.')
  }
  if (!dbEnvTag) {
    throw new EnvGuardError('R2', 'DB_ENV_TAG is not set.')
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
export function gateClient<T extends object>(client: T, gate: () => Promise<void>): T {
  const methods = client as unknown as Record<string, (...args: unknown[]) => unknown>
  const invokeQuery = (method: string, args: unknown[]) =>
    gateQuery(methods[method](...args) as object, gate)

  const wrapTransaction = (method: 'begin' | 'savepoint', args: unknown[]) => {
    const callbackIndex = typeof args[0] === 'string' ? 1 : 0
    const callback = args[callbackIndex]
    if (typeof callback !== 'function') {
      throw new EnvGuardError('R8', `Invalid ${method} callback on a guarded client.`)
    }

    const guardedArgs = [...args]
    guardedArgs[callbackIndex] = (transactionClient: object) =>
      callback(gateClient(transactionClient, gate))
    return gate().then(() => methods[method](...guardedArgs))
  }

  const facade = function guardedSqlTag(...args: unknown[]) {
    return gateQuery(Reflect.apply(client as (...values: unknown[]) => object, client, args), gate)
  }

  return new Proxy(facade, {
    apply(_target, _thisArg, args) {
      return gateQuery(Reflect.apply(client as (...values: unknown[]) => object, client, args), gate)
    },
    get(_target, prop) {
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
        return (...args: unknown[]) => gate().then(() => methods.reserve(...args)).then((reserved) => gateClient(reserved as object, gate))
      }
      if (prop === 'savepoint') {
        return (...args: unknown[]) => wrapTransaction('savepoint', args)
      }
      if (prop === 'listen' || prop === 'notify' || prop === 'subscribe') {
        return (...args: unknown[]) => gate().then(() => methods[prop](...args))
      }
      if (prop === 'end' || prop === 'close') {
        return (...args: unknown[]) => methods[prop](...args)
      }
      if (prop === 'options' || prop === 'parameters' || prop === 'CLOSE' || prop === 'END' || prop === 'PostgresError' || prop === 'types' || prop === 'typed' || prop === 'array' || prop === 'json') {
        return Reflect.get(client, prop, client)
      }

      if (typeof prop === 'symbol') {
        return undefined
      }

      throw new EnvGuardError('R8', `Client property "${prop}" is not supported on a guarded client.`)
    },
  }) as unknown as T
}
