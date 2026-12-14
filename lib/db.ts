import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from './schema'
import {
  clearLegacyGlobalSql,
  createBuildDbBlocker,
  createAdvisoryDevDbGate,
  DB_TAG_QUERY,
  extractDbTag,
  gateClient,
  getDevelopmentClient,
  initializeDatabase,
  type GuardedEnvironment,
} from './env-guard'

type SqlClient = ReturnType<typeof postgres>

const globalForDb = globalThis as unknown as {
  guardedSql: SqlClient | undefined
  guardedSqlUrl: string | undefined
  sql?: unknown
}

clearLegacyGlobalSql(process.env, globalForDb)

function createDevelopmentDatabase(databaseUrl: string, dbHost: GuardedEnvironment['dbHost']) {
  try {
    const guardedClient = getDevelopmentClient(globalForDb, databaseUrl, () => {
      const rawClient = postgres(databaseUrl, { prepare: false, idle_timeout: 20 })
      return gateClient(
        rawClient,
        createAdvisoryDevDbGate(async () => {
          const diagnosticClient = postgres(databaseUrl, { max: 1, prepare: false, connect_timeout: 5 })
          try {
            return extractDbTag(await diagnosticClient.unsafe(DB_TAG_QUERY))
          } finally {
            await diagnosticClient.end({ timeout: 5 })
          }
        }, dbHost),
      )
    })
    return drizzle(guardedClient, { schema })
  } catch {
    console.error('Development database initialization failed; restart the process if its URL changed.')
    return null
  }
}

function createProductionDatabase(databaseUrl: string) {
  try {
    return drizzle(postgres(databaseUrl, { prepare: false }), { schema })
  } catch (error) {
    console.error('Database initialization failed:', error)
    return null
  }
}

const db = initializeDatabase(process.env, {
  buildBlocked: () => createBuildDbBlocker<ReturnType<typeof drizzle>>(),
  production: createProductionDatabase,
  development: createDevelopmentDatabase,
})

export { db }
