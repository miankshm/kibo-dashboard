import {
  assertDevelopmentDbTag,
  DB_TAG_QUERY,
  extractDbTag,
  isBuildPhase,
  readEnvValue,
  validateEnvironment,
} from './lib/env-guard'

// Early Development check at server start. lib/db.ts gates every query on its own, so this is not the only protection.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || isBuildPhase(process.env)) {
    return
  }

  // Production does nothing here: no extra database access and no new startup failure mode.
  if (readEnvValue(process.env.APP_ENV) !== 'development') {
    return
  }

  const { dbHost } = validateEnvironment(process.env)
  const databaseUrl = readEnvValue(process.env.DATABASE_URL)

  if (!databaseUrl) {
    return
  }

  const { default: postgres } = await import('postgres')
  const sql = postgres(databaseUrl, { max: 1, prepare: false })

  try {
    assertDevelopmentDbTag(extractDbTag(await sql.unsafe(DB_TAG_QUERY)), dbHost)
  } finally {
    await sql.end({ timeout: 5 })
  }
}
