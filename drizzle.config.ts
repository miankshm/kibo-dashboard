import { config as loadEnv } from 'dotenv'
import { defineConfig } from 'drizzle-kit'
import { resolveDatabaseEnvironment } from './lib/env-guard'
import { assertDevelopmentEnvIsolated } from './scripts/dev-env-isolation'

if (process.argv.some((arg) => arg === 'migrate' || arg === 'push')) {
  throw new Error('[env-guard] Direct migration and push are blocked. Use the Development migration wrapper.')
}

assertDevelopmentEnvIsolated(process.env)
loadEnv({ path: '.env.local', quiet: true })

// R1-R7 apply to every drizzle-kit command, so a misconfigured target fails before any connection.
const { appEnv, databaseUrl } = resolveDatabaseEnvironment(process.env)

// Production migrations are blocked; enabling them needs a separately approved procedure and code change.
if (appEnv === 'production') {
  throw new Error('[env-guard] Production migrations are blocked in this configuration.')
}

export default defineConfig({
  out: './drizzle',
  schema: './lib/schema.ts',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl,
  },
})
