export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.APP_ENV === 'demo'
}

// Accepts a raw connection string and returns its host without the "-pooler" suffix,
// so the direct and pooled endpoints of the same Neon project compare equal.
export function getDatabaseEndpointHost(databaseUrl: string | undefined): string | null {
  const trimmed = databaseUrl?.trim().replace(/^['"]|['"]$/g, '')
  if (!trimmed) {
    return null
  }

  try {
    const host = new URL(trimmed).hostname.toLowerCase()
    return host.replace(/^([^.]+)-pooler(?=\.)/, '$1')
  } catch {
    return null
  }
}

// Fails closed: destructive demo operations run only when the demo DB host is known
// and differs from the production DB host (PRODUCTION_DB_HOST, host name only, no credentials).
export function assertDemoDatabaseIsSafe(env: NodeJS.ProcessEnv = process.env): void {
  if (!isDemoMode(env)) {
    throw new Error('Demo mode is not enabled (APP_ENV=demo).')
  }

  const demoHost = getDatabaseEndpointHost(env.DATABASE_URL)
  const productionHost = getDatabaseEndpointHost(env.PRODUCTION_DB_HOST)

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
