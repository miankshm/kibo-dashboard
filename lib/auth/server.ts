import { createNeonAuth } from '@neondatabase/auth/next/server'
import { isDemoMode } from '@/lib/demo-mode'

const baseUrl = process.env.NEON_AUTH_BASE_URL
const cookieSecret = process.env.NEON_AUTH_COOKIE_SECRET

if (!baseUrl || !cookieSecret) {
  console.warn('NEON_AUTH_BASE_URL and NEON_AUTH_COOKIE_SECRET must be configured.')
}

// The hardcoded fallback secret is public, so it must never sign sessions in production or demo.
if (!cookieSecret && (isDemoMode() || process.env.VERCEL_ENV === 'production')) {
  throw new Error('NEON_AUTH_COOKIE_SECRET must be set in production and demo environments.')
}

export const auth = createNeonAuth({
  baseUrl: baseUrl ?? '',
  cookies: {
    secret: cookieSecret ?? 'development-only-neon-auth-cookie-secret',
    sameSite: 'lax',
  },
})