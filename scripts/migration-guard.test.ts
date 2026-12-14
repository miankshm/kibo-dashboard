import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
// @ts-ignore Node requires the .ts extension here.
import { runDevelopmentMigration } from './migration-guard.ts'

const url = 'postgresql://kibo_migrator_login:fake-secret@dev.example.test/db'
const env = { APP_ENV: 'development', DB_ENV_TAG: 'development', DEV_MIGRATION_DATABASE_URL: url, PROD_DB_HOST: 'prod.example.test' }

function fixture(tag: string) {
  const state = { urls: [] as string[], queries: [] as string[], ended: 0, migrated: 0 }
  const createRaw = () => Object.assign(() => Promise.resolve([]), {
    unsafe: (query: string) => { state.queries.push(query); return Promise.resolve([{ tag }]) },
    end: async () => { state.ended += 1 },
  })
  return {
    state,
    create: (value: string) => { state.urls.push(value); return createRaw() },
    migrate: async (client: ReturnType<typeof createRaw>) => {
      state.migrated += 1
      await client.unsafe('migration query')
    },
  }
}

test('migration and advisory R8 use the same fixed URL', async () => {
  const fake = fixture('development')
  await runDevelopmentMigration(env, [], fake.create, fake.migrate)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(fake.state.urls, [url, url])
  assert.equal(fake.state.queries.length, 2)
  assert.match(fake.state.queries[0], /current_setting/)
  assert.equal(fake.state.migrated, 1)
  assert.equal(fake.state.ended, 2)
})

test('migration continues when advisory R8 finds a different tag', async () => {
  const fake = fixture('production')
  await runDevelopmentMigration(env, [], fake.create, fake.migrate)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fake.state.migrated, 1)
  assert.equal(fake.state.ended, 2)
})

test('migration proceeds without waiting for a stalled advisory R8 connection', async () => {
  let created = 0
  let migrated = false
  let ended = 0
  const create = () => {
    created += 1
    return Object.assign(() => Promise.resolve([]), {
      unsafe: () => created === 1 ? Promise.resolve([]) : new Promise<unknown>(() => undefined),
      end: async () => { ended += 1 },
    })
  }
  await runDevelopmentMigration(env, [], create, async () => { migrated = true })
  assert.equal(migrated, true)
  assert.equal(created, 2)
  assert.equal(ended, 1)
})

test('production and CLI overrides are rejected before creating a client', async () => {
  const fake = fixture('development')
  const production = { ...env, APP_ENV: 'production', DB_ENV_TAG: 'production', DATABASE_URL: 'postgresql://prod.example.test/db', VERCEL_ENV: 'production', ALLOW_PROD_MIGRATION: 'true' }
  await assert.rejects(runDevelopmentMigration(production, [], fake.create, fake.migrate), /blocked/)
  await assert.rejects(runDevelopmentMigration(env, ['--url=postgresql://other/db'], fake.create, fake.migrate), /arguments/)
  assert.deepEqual(fake.state.urls, [])
})

test('migration failure still closes its clients', async () => {
  const fake = fixture('development')
  await assert.rejects(runDevelopmentMigration(env, [], fake.create, async () => { throw new Error('failure') }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fake.state.ended, 2)
})

test('default Drizzle configuration rejects direct migrate and push before loading dotenv', () => {
  const source = readFileSync(new URL('../drizzle.config.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  for (const command of ['migrate', 'push']) {
    let dotenvLoaded = false
    const requireFake = (name: string) => {
      if (name === 'dotenv') return { config: () => { dotenvLoaded = true } }
      if (name === 'drizzle-kit') return { defineConfig: (config: unknown) => config }
      return {}
    }
    assert.throws(() => runInNewContext(compiled, { exports: {}, require: requireFake, process: { argv: ['node', 'drizzle-kit', command] } }), /Direct migration and push are blocked/)
    assert.equal(dotenvLoaded, false)
  }
})

test('invalid development environment is blocked before creating any client', async () => {
  const fake = fixture('development')
  await assert.rejects(runDevelopmentMigration({ ...env, DB_ENV_TAG: 'production' }, [], fake.create, fake.migrate), /R3/)
  assert.deepEqual(fake.state.urls, [])
  assert.equal(fake.state.migrated, 0)
})

test('migration rejects missing or application credentials before creating a client', async () => {
  const fake = fixture('development')
  await assert.rejects(runDevelopmentMigration({ ...env, DEV_MIGRATION_DATABASE_URL: undefined }, [], fake.create, fake.migrate), /R2/)
  await assert.rejects(runDevelopmentMigration({ ...env, DEV_MIGRATION_DATABASE_URL: 'postgresql://kibo_app_login:fake@dev.example.test/db' }, [], fake.create, fake.migrate), /R2/)
  await assert.rejects(runDevelopmentMigration({ ...env, DATABASE_URL: 'postgresql://user:fake@prod.example.test/db' }, [], fake.create, fake.migrate), /R2/)
  assert.deepEqual(fake.state.urls, [])
})