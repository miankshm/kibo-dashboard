// Shared by lib/demo-mode.ts (runtime guard) and scripts/dev-demo.mjs (startup check),
// so both compare the same normalized host name.

/**
 * Accepts a host name (e.g. "ep-x.neon.tech") or a connection URL and returns the
 * lowercased host with the Neon "-pooler" suffix removed, so direct and pooled
 * endpoints of the same project compare equal. Credentials are never compared.
 *
 * @param {string | undefined} value
 * @returns {string | null}
 */
export function getDemoDbHost(value) {
  const trimmed = value?.trim().replace(/^['"]|['"]$/g, '')
  if (!trimmed) {
    return null
  }

  let host
  try {
    host = trimmed.includes('://') ? new URL(trimmed).hostname : trimmed
  } catch {
    return null
  }

  host = host.toLowerCase().replace(/^([^.]+)-pooler(?=\.)/, '$1')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null
}
