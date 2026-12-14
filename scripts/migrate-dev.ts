import { config as loadEnv } from 'dotenv'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
// @ts-ignore Node requires the .ts extension here.
import { EnvGuardError } from '../lib/env-guard.ts'
// @ts-ignore Node requires the .ts extension here.
import { assertDevelopmentEnvIsolated } from './dev-env-isolation.ts'
// @ts-ignore Node requires the .ts extension here.
import { runDevelopmentMigration } from './migration-guard.ts'

try {
  assertDevelopmentEnvIsolated(process.env)
} catch {
  console.error('[env-guard] Development migration requires an isolated workspace without Production DATABASE_URL.')
  process.exit(1)
}
loadEnv({ path: '.env.local', quiet: true })

runDevelopmentMigration(
  { ...process.env },
  process.argv.slice(2),
  (url) => postgres(url, { max: 1, prepare: false }),
  (client) => migrate(drizzle(client), { migrationsFolder: './drizzle' }),
).then(() => {
  console.log('Development migration completed.')
}).catch((error: unknown) => {
  const messages: Record<string, string> = {
    M1: 'Production migrations are blocked.',
    M2: 'Migration arguments are not allowed.',
    R8: 'Development database tag validation failed.',
  }
  const message = error instanceof EnvGuardError
    ? messages[error.rule] ?? 'Environment validation failed.'
    : 'Migration failed; no connection details are shown.'
  console.error(`[env-guard] ${message}`)
  process.exitCode = 1
})