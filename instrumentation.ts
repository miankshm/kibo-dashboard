import { isBuildPhase, readEnvValue, validateEnvironment } from './lib/env-guard'

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || isBuildPhase(process.env)) {
    return
  }

  // Production does nothing here: no extra database access and no new startup failure mode.
  if (readEnvValue(process.env.APP_ENV) !== 'development') {
    return
  }

  validateEnvironment(process.env)
}
