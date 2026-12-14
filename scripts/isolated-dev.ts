import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
// @ts-ignore Node requires the .ts extension here.
import { assertDevelopmentEnvIsolated } from './dev-env-isolation.ts'

try {
  const command = process.argv[2]
  if (!['next', 'studio', 'generate'].includes(command) || process.argv.length !== 3) {
    throw new Error('Unsupported Development command or arguments.')
  }
  assertDevelopmentEnvIsolated(process.env)
  const require = createRequire(import.meta.url)
  const cli = command === 'next' ? require.resolve('next/dist/bin/next') : join(dirname(require.resolve('drizzle-kit')), 'bin.cjs')
  const child = spawn(process.execPath, [cli, command === 'next' ? 'dev' : command], { stdio: 'inherit' })
  child.on('error', () => { console.error('Development server could not be started.'); process.exitCode = 1 })
  child.on('exit', (code) => { process.exitCode = code ?? 1 })
  process.on('SIGINT', () => { child.kill('SIGINT') })
  process.on('SIGTERM', () => { child.kill('SIGTERM') })
} catch {
  console.error('Development startup blocked: use an isolated workspace and no extra command arguments.')
  process.exitCode = 1
}