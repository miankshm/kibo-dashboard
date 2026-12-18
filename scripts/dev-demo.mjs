// Starts the dev server with demo settings from .env.demo.local (gitignored).
// Plain `npm run dev` keeps using .env.local (production data), so the two modes stay separate.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

const envFile = '.env.demo.local'

if (!existsSync(envFile)) {
  console.error(`${envFile} not found. Create it with APP_ENV=demo, DATABASE_URL (demo DB), PRODUCTION_DB_HOST and the other demo variables.`)
  process.exit(1)
}

process.loadEnvFile(envFile)

// Same host normalization as lib/demo-mode.ts: lowercase and drop the "-pooler" suffix.
function dbHost(url) {
  const host = new URL(url).hostname.toLowerCase()
  return host.replace(/-pooler(?=\.)/, '')
}

if (process.env.APP_ENV !== 'demo') {
  console.error(`${envFile} must set APP_ENV=demo.`)
  process.exit(1)
}

const productionHost = process.env.PRODUCTION_DB_HOST?.trim().toLowerCase()
if (!productionHost) {
  console.error(`${envFile} must set PRODUCTION_DB_HOST.`)
  process.exit(1)
}

let demoHost
try {
  demoHost = dbHost(process.env.DATABASE_URL ?? '')
} catch {
  console.error(`${envFile} must set a valid DATABASE_URL.`)
  process.exit(1)
}

if (demoHost === productionHost) {
  console.error('DATABASE_URL points at the production database. Refusing to start demo mode.')
  process.exit(1)
}

const require = createRequire(import.meta.url)
const nextBin = require.resolve('next/dist/bin/next')
const child = spawn(process.execPath, [nextBin, 'dev'], { stdio: 'inherit', env: process.env })
child.on('exit', (code) => process.exit(code ?? 0))
