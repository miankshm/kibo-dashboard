import { getDemoDbHost } from './demo-db-host.mjs'

export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.APP_ENV === 'demo'
}

// NEXT_PUBLIC_* values are inlined at build time, so client components can use this too.
// The demo is English-only for on-site presentations: no Korean UI and no language toggle.
export const isDemoBuild = process.env.NEXT_PUBLIC_APP_ENV === 'demo'

// Fails closed: destructive demo operations run only when the demo DB host is known
// and differs from the production DB host. PRODUCTION_DB_HOST may be a host name or a
// connection URL; only the host is compared.
export function assertDemoDatabaseIsSafe(env: NodeJS.ProcessEnv = process.env): void {
  if (!isDemoMode(env)) {
    throw new Error('Demo mode is not enabled (APP_ENV=demo).')
  }

  const demoHost = getDemoDbHost(env.DATABASE_URL)
  const productionHost = getDemoDbHost(env.PRODUCTION_DB_HOST)

  if (!demoHost) {
    throw new Error('DATABASE_URL is missing or invalid.')
  }

  if (!productionHost) {
    throw new Error('PRODUCTION_DB_HOST must be set so the demo reset can verify it is not touching production.')
  }

  if (demoHost === productionHost) {
    throw new Error('DATABASE_URL points to the production database. Demo reset was blocked.')
  }
}
