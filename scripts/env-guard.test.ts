import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql as drizzleSql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
// @ts-ignore Node requires the .ts extension here; tsconfig does not enable allowImportingTsExtensions.
import { assertDevelopmentDbTag, clearLegacyGlobalSql, createBuildDbBlocker, createDevDbGate, EnvGuardError, extractDbTag, gateClient, initializeDatabase, isBuildPhase, normalizeHost, validateEnvironment } from '../lib/env-guard.ts'

const PROD_HOST = 'ep-prod-456.us-east-2.aws.neon.tech'
const SECRET = 'super-secret-password'

const devEnv = (overrides: Record<string, string | undefined> = {}) => ({
  APP_ENV: 'development',
  DB_ENV_TAG: 'development',
  DATABASE_URL: `postgresql://user:${SECRET}@ep-dev-123.us-east-2.aws.neon.tech/db?sslmode=require`,
  PROD_DB_HOST: PROD_HOST,
  ...overrides,
})

const prodEnv = (overrides: Record<string, string | undefined> = {}) => ({
  APP_ENV: 'production',
  DB_ENV_TAG: 'production',
  DATABASE_URL: `postgresql://user:${SECRET}@${PROD_HOST}/db?sslmode=require`,
  PROD_DB_HOST: PROD_HOST,
  VERCEL_ENV: 'production',
  ...overrides,
})

function expectRule(run: () => unknown, rule: string) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof EnvGuardError, 'expected EnvGuardError')
    assert.equal(error.rule, rule)
    assert.ok(!error.message.includes(SECRET), 'error must not leak the password')
    assert.ok(!error.message.includes('postgresql://'), 'error must not leak the URL')
    return true
  })
}

test('valid development and production environments pass', () => {
  assert.deepEqual(validateEnvironment(devEnv()), { appEnv: 'development', dbHost: 'ep-dev-123.us-east-2.aws.neon.tech' })
  assert.equal(validateEnvironment(prodEnv()).appEnv, 'production')
  assert.equal(validateEnvironment(devEnv({ VERCEL_ENV: 'preview' })).appEnv, 'development')
  assert.equal(validateEnvironment(devEnv({ VERCEL_ENV: 'development' })).appEnv, 'development')
})

test('R1: APP_ENV missing or invalid fails closed', () => {
  expectRule(() => validateEnvironment(devEnv({ APP_ENV: undefined })), 'R1')
  expectRule(() => validateEnvironment(devEnv({ APP_ENV: '' })), 'R1')
  expectRule(() => validateEnvironment(devEnv({ APP_ENV: 'staging' })), 'R1')
  expectRule(() => validateEnvironment(devEnv({ APP_ENV: 'Production' })), 'R1')
})

test('R2: missing variables or unparsable DATABASE_URL fail closed', () => {
  expectRule(() => validateEnvironment(devEnv({ DATABASE_URL: undefined })), 'R2')
  expectRule(() => validateEnvironment(devEnv({ PROD_DB_HOST: undefined })), 'R2')
  expectRule(() => validateEnvironment(devEnv({ DB_ENV_TAG: undefined })), 'R2')
  expectRule(() => validateEnvironment(devEnv({ DATABASE_URL: `not a url ${SECRET}` })), 'R2')
  expectRule(() => validateEnvironment(devEnv({ PROD_DB_HOST: 'postgresql://host/db' })), 'R2')
})

test('R2: quoted values are accepted like the existing DATABASE_URL normalization', () => {
  const quoted = devEnv({ DATABASE_URL: `"postgresql://user:${SECRET}@ep-dev-123.us-east-2.aws.neon.tech/db"` })
  assert.equal(validateEnvironment(quoted).dbHost, 'ep-dev-123.us-east-2.aws.neon.tech')
})

test('R3: DB_ENV_TAG must equal APP_ENV', () => {
  expectRule(() => validateEnvironment(devEnv({ DB_ENV_TAG: 'production' })), 'R3')
  expectRule(() => validateEnvironment(prodEnv({ DB_ENV_TAG: 'development' })), 'R3')
  expectRule(() => validateEnvironment(devEnv({ DB_ENV_TAG: 'other' })), 'R3')
})

test('R4: Vercel environment must agree with APP_ENV', () => {
  expectRule(() => validateEnvironment(devEnv({ VERCEL_ENV: 'production' })), 'R4')
  expectRule(() => validateEnvironment(prodEnv({ VERCEL_ENV: 'preview' })), 'R4')
  expectRule(() => validateEnvironment(prodEnv({ VERCEL_ENV: 'development' })), 'R4')
  expectRule(() => validateEnvironment(devEnv({ VERCEL_ENV: 'unknown' })), 'R4')
})

test('R5: outside Vercel only development is allowed', () => {
  expectRule(() => validateEnvironment(prodEnv({ VERCEL_ENV: undefined })), 'R5')
  assert.equal(validateEnvironment(devEnv({ VERCEL_ENV: undefined })).appEnv, 'development')
})

test('R6: development cannot use the production database host', () => {
  const direct = devEnv({ DATABASE_URL: `postgresql://user:${SECRET}@${PROD_HOST}/db` })
  expectRule(() => validateEnvironment(direct), 'R6')

  const pooled = devEnv({ DATABASE_URL: `postgresql://user:${SECRET}@ep-prod-456-pooler.us-east-2.aws.neon.tech/db` })
  expectRule(() => validateEnvironment(pooled), 'R6')

  const upperCase = devEnv({ DATABASE_URL: `postgresql://user:${SECRET}@EP-PROD-456.US-EAST-2.AWS.NEON.TECH/db` })
  expectRule(() => validateEnvironment(upperCase), 'R6')

  expectRule(() => validateEnvironment(devEnv({ DATABASE_URL: `postgresql://user:${SECRET}@${PROD_HOST}/db`, VERCEL_ENV: 'preview' })), 'R6')
})

test('R7: production must use PROD_DB_HOST only', () => {
  expectRule(() => validateEnvironment(prodEnv({ DATABASE_URL: `postgresql://user:${SECRET}@ep-dev-123.us-east-2.aws.neon.tech/db` })), 'R7')
  const pooledProd = prodEnv({ DATABASE_URL: `postgresql://user:${SECRET}@ep-prod-456-pooler.us-east-2.aws.neon.tech/db` })
  assert.equal(validateEnvironment(pooledProd).appEnv, 'production')
})

test('normalizeHost lowercases and strips the Neon pooler suffix', () => {
  assert.equal(normalizeHost('EP-ABC-123-POOLER.us-east-2.aws.neon.tech'), 'ep-abc-123.us-east-2.aws.neon.tech')
  assert.equal(normalizeHost('ep-abc-123.us-east-2.aws.neon.tech.'), 'ep-abc-123.us-east-2.aws.neon.tech')
  assert.equal(normalizeHost('localhost'), 'localhost')
})

test('build phase is detected only for the Next production build', () => {
  assert.equal(isBuildPhase({ NEXT_PHASE: 'phase-production-build' }), true)
  assert.equal(isBuildPhase({ NEXT_PHASE: 'phase-production-server' }), false)
  assert.equal(isBuildPhase({}), false)
})

test('Build initialization creates neither postgres nor Drizzle clients for Production or Development', () => {
  for (const appEnv of ['production', 'development']) {
    let postgresCreated = 0
    let drizzleCreated = 0
    const env = {
      ...devEnv(),
      APP_ENV: appEnv,
      DB_ENV_TAG: appEnv,
      VERCEL_ENV: appEnv === 'production' ? 'production' : 'preview',
      DATABASE_URL: `postgresql://user:${SECRET}@${appEnv === 'production' ? PROD_HOST : 'ep-dev-123.us-east-2.aws.neon.tech'}/db`,
      NEXT_PHASE: 'phase-production-build',
    }

    const db = initializeDatabase<{ select(): unknown }>(env, {
      buildBlocked: () => createBuildDbBlocker<{ select(): unknown }>(),
      production: () => { postgresCreated += 1; drizzleCreated += 1; return { select: () => undefined } },
      development: () => { postgresCreated += 1; drizzleCreated += 1; return { select: () => undefined } },
    })

    assert.equal(postgresCreated, 0)
    assert.equal(drizzleCreated, 0)
    assert.throws(() => db?.select(), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, 'Database access is blocked during the Next.js build.')
      assert.ok(!error.message.includes(SECRET))
      return true
    })
  }
})

test('legacy raw globalThis.sql is removed only outside Production', () => {
  const developmentGlobal: { sql?: unknown } = { sql: { rawClient: true } }
  clearLegacyGlobalSql({ NODE_ENV: 'development' }, developmentGlobal)
  assert.equal(Object.prototype.hasOwnProperty.call(developmentGlobal, 'sql'), false)

  const productionGlobal: { sql?: unknown } = { sql: { existing: true } }
  clearLegacyGlobalSql({ NODE_ENV: 'production' }, productionGlobal)
  assert.deepEqual(productionGlobal.sql, { existing: true })
})

test('R8: only a development tag passes', () => {
  assert.doesNotThrow(() => assertDevelopmentDbTag('development', 'host'))
  expectRule(() => assertDevelopmentDbTag(null, 'host'), 'R8')
  expectRule(() => assertDevelopmentDbTag(undefined, 'host'), 'R8')
  expectRule(() => assertDevelopmentDbTag('production', 'host'), 'R8')
  expectRule(() => assertDevelopmentDbTag('', 'host'), 'R8')
})

test('extractDbTag reads the first row and tolerates empty results', () => {
  assert.equal(extractDbTag([{ tag: 'development' }]), 'development')
  assert.equal(extractDbTag([{ tag: null }]), null)
  assert.equal(extractDbTag([]), null)
  assert.equal(extractDbTag(undefined), null)
})

test('R8 gate: reads the tag once and caches a mismatch', async () => {
  let reads = 0
  const gate = createDevDbGate(async () => {
    reads += 1
    return 'production'
  }, 'host')

  await assert.rejects(gate(), (error: unknown) => error instanceof EnvGuardError && error.rule === 'R8')
  await assert.rejects(gate(), (error: unknown) => error instanceof EnvGuardError && error.rule === 'R8')
  assert.equal(reads, 1)
})

test('R8 gate: a failed tag read is reported as R8 and retried later', async () => {
  let reads = 0
  const gate = createDevDbGate(async () => {
    reads += 1
    if (reads === 1) {
      throw new Error(`connect failed ${SECRET}`)
    }
    return 'development'
  }, 'host')

  await assert.rejects(gate(), (error: unknown) => {
    assert.ok(error instanceof EnvGuardError)
    assert.ok(!error.message.includes(SECRET))
    return error.rule === 'R8'
  })
  await gate()
  await gate()
  assert.equal(reads, 2)
})

class FakeQuery {
  executed = 0
  cancelled = 0

  then(onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
    this.executed += 1
    return Promise.resolve([{ ok: true }]).then(onFulfilled, onRejected)
  }

  simple() {
    return this
  }

  raw() {
    return this
  }

  values() {
    return this
  }

  readable() {
    return Promise.resolve(this)
  }

  writable() {
    return Promise.resolve(this)
  }

  forEach() {
    this.executed += 1
    return Promise.resolve([])
  }

  cursor() {
    this.executed += 1
    return this
  }

  describe() {
    this.executed += 1
    return this
  }

  stream() {
    this.executed += 1
    return this
  }

  cancel() {
    this.cancelled += 1
  }
}

function createFakeClient() {
  const state = { queries: [] as FakeQuery[], begins: 0, savepoints: 0, largeObjects: 0 }
  const make = () => {
    const query = new FakeQuery()
    state.queries.push(query)
    return query
  }

  const makeTransactionClient = (): Record<string, unknown> => {
    const transactionClient = Object.assign(() => make(), {
      options: { parsers: {}, serializers: {} },
      unsafe: () => make(),
      file: () => make(),
      savepoint: async (...args: unknown[]) => {
        state.savepoints += 1
        const callback = args[args.length - 1] as (client: object) => unknown
        return callback(makeTransactionClient())
      },
      largeObject: async () => {
        state.largeObjects += 1
        return {}
      },
    })
    return transactionClient as unknown as Record<string, unknown>
  }

  const client = Object.assign(() => make(), {
    options: { parsers: {}, serializers: {} },
    unsafe: () => make(),
    file: () => make(),
    largeObject: async () => {
      state.largeObjects += 1
      return {}
    },
    begin: async (...args: unknown[]) => {
      state.begins += 1
      const callback = args[args.length - 1] as (client: object) => unknown
      return callback(makeTransactionClient())
    },
    end: async () => undefined,
  })

  return { client, state }
}

test('gated client: no query starts before the gate passes', async () => {
  const { client, state } = createFakeClient()
  let release: () => void = () => undefined
  const open = new Promise<void>((resolve) => { release = resolve })
  const guarded = gateClient(client, () => open)

  const pending = guarded.unsafe().values()
  const tagged = guarded()
  const started = Promise.all([pending, tagged])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(state.queries.every((query) => query.executed === 0), true)

  release()
  assert.deepEqual(await started, [[{ ok: true }], [{ ok: true }]])
})

test('gated client: a failing gate blocks queries, transactions and execute()', async () => {
  const { client, state } = createFakeClient()
  const guarded = gateClient(client, async () => {
    throw new EnvGuardError('R8', 'blocked')
  })

  await assert.rejects(Promise.resolve(guarded.unsafe()), (error: unknown) => error instanceof EnvGuardError)
  await assert.rejects(Promise.resolve(guarded.unsafe().values()), (error: unknown) => error instanceof EnvGuardError)
  await assert.rejects(guarded.begin(async () => 'x'), (error: unknown) => error instanceof EnvGuardError)
  for (const method of ['execute', 'cancel', 'cursor', 'describe', 'forEach', 'readable', 'stream', 'writable']) {
    assert.throws(() => (guarded.unsafe() as unknown as Record<string, () => unknown>)[method](), EnvGuardError)
  }
  assert.throws(() => guarded.largeObject(), EnvGuardError)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(state.begins, 0)
  assert.equal(state.largeObjects, 0)
  assert.equal(state.queries.every((query) => query.executed === 0), true)
  assert.equal(state.queries.every((query) => query.cancelled === 0), true)
})

test('gated client: unrelated members pass through', async () => {
  const { client } = createFakeClient()
  const guarded = gateClient(client, async () => undefined)

  assert.equal(guarded.options, client.options)
  await guarded.end()
})

test('gated client: hidden raw client and query internals cannot be recovered by reflection', async () => {
  const { client } = createFakeClient()
  const guarded = gateClient(client, async () => undefined)
  const pending = guarded.unsafe()

  assert.equal(Reflect.ownKeys(guarded).some((key) => key === 'unsafe'), false)
  assert.equal(Object.getOwnPropertyDescriptor(guarded, 'unsafe'), undefined)
  assert.equal(Reflect.ownKeys(pending).includes('handler'), false)
  assert.equal(Object.getOwnPropertyDescriptor(pending, 'handler'), undefined)
  assert.throws(() => guarded.largeObject(), EnvGuardError)
})

test('actual Drizzle client exposes only the gated client as $client and gates queries', async () => {
  const { client, state } = createFakeClient()
  const order: string[] = []
  const gate = createDevDbGate(async () => {
    order.push('R8')
    return 'development'
  }, 'dev-host')
  const guarded = gateClient(client, gate)
  const db = drizzle(guarded as never)

  assert.equal(db.$client, guarded)
  await db.execute(drizzleSql`select 1`)
  assert.deepEqual(order, ['R8'])
  assert.equal(state.queries.at(-1)?.executed, 1)
  assert.equal(Reflect.ownKeys(db.$client).some((key) => key === 'unsafe'), false)
})

test('actual Drizzle transactions and nested savepoints stay on the guarded facade', async () => {
  const { client, state } = createFakeClient()
  const order: string[] = []
  const guarded = gateClient(client, createDevDbGate(async () => {
    order.push('R8')
    return 'development'
  }, 'dev-host'))
  const db = drizzle(guarded as never)

  await db.transaction(async (tx) => {
    await tx.execute(drizzleSql`select 1`)
    await tx.transaction(async (nested) => {
      await nested.execute(drizzleSql`select 2`)
    })
  })

  assert.deepEqual(order, ['R8'])
  assert.equal(state.begins, 1)
  assert.equal(state.savepoints, 1)
  assert.equal(state.queries.every((query) => query.executed === 1), true)
})

test('actual Drizzle never executes SQL when R8 fails', async () => {
  const { client, state } = createFakeClient()
  const guarded = gateClient(client, async () => { throw new EnvGuardError('R8', 'blocked') })
  const db = drizzle(guarded as never)

  await assert.rejects(db.execute(drizzleSql`select 1`), (error: unknown) =>
    error instanceof Error && error.cause instanceof EnvGuardError,
  )
  await assert.rejects(db.transaction(async (tx) => tx.execute(drizzleSql`select 2`)), (error: unknown) =>
    error instanceof EnvGuardError || (error instanceof Error && error.cause instanceof EnvGuardError),
  )
  assert.equal(state.begins, 0)
  assert.equal(state.queries.every((query) => query.executed === 0), true)
})
