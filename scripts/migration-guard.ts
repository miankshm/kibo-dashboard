// @ts-ignore Node requires the .ts extension here.
import { createAdvisoryDevDbGate, DB_TAG_QUERY, EnvGuardError, extractDbTag, gateClient, resolveDatabaseEnvironment } from '../lib/env-guard.ts'
import type { EnvSource } from '../lib/env-guard'

type MigrationClient = {
  unsafe(query: string): PromiseLike<unknown>
  end(options?: { timeout?: number }): Promise<void>
}

export async function runDevelopmentMigration<T extends MigrationClient>(
  env: EnvSource,
  args: string[],
  createClient: (url: string) => T,
  migrate: (client: T) => Promise<void>,
): Promise<void> {
  if (args.length !== 0) throw new EnvGuardError('M2', 'Migration arguments are not allowed.')
  const { appEnv, dbHost, databaseUrl } = resolveDatabaseEnvironment(env, 'migration')
  if (appEnv !== 'development') throw new EnvGuardError('M1', 'Production migrations are blocked.')
  const rawClient = createClient(databaseUrl)
  try {
    const gate = createAdvisoryDevDbGate(async () => {
      const diagnosticClient = createClient(databaseUrl)
      try {
        return extractDbTag(await diagnosticClient.unsafe(DB_TAG_QUERY))
      } finally {
        await diagnosticClient.end({ timeout: 5 })
      }
    }, dbHost)
    await gate()
    await migrate(gateClient(rawClient, gate))
  } finally {
    await rawClient.end({ timeout: 5 })
  }
}