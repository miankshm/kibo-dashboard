import { config as loadEnv } from 'dotenv'
import { defineConfig } from 'drizzle-kit'
import { readEnvValue, validateEnvironment } from './lib/env-guard'

loadEnv({ path: '.env.local', quiet: true })

// R1-R7 apply to every drizzle-kit command, so a misconfigured target fails before any connection.
const { appEnv } = validateEnvironment(process.env)

// Production migrations are blocked; enabling them needs a separately approved procedure and code change.
if (appEnv === 'production') {
  throw new Error('[env-guard] Production migrations are blocked in this configuration.')
}

export default defineConfig({
  out: './drizzle',
  schema: './lib/schema.ts',
  dialect: 'postgresql',
  dbCredentials: {
    url: readEnvValue(process.env.DATABASE_URL) as string,
  },
})
