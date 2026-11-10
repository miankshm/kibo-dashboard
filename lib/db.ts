import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from './schema'
import {
  clearLegacyGlobalSql,
  createBuildDbBlocker,
  createDevDbGate,
  DB_TAG_QUERY,
  extractDbTag,
  gateClient,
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
    if (globalForDb.guardedSql && globalForDb.guardedSqlUrl === databaseUrl) {
      return drizzle(globalForDb.guardedSql, { schema })
    }

    const rawClient = postgres(databaseUrl, { prepare: false })
    const guardedClient = gateClient(
      rawClient,
      createDevDbGate(async () => extractDbTag(await rawClient.unsafe(DB_TAG_QUERY)), dbHost),
    )

    globalForDb.guardedSql = guardedClient
    globalForDb.guardedSqlUrl = databaseUrl
    return drizzle(guardedClient, { schema })
  } catch (error) {
    console.error('Database initialization failed:', error)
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
