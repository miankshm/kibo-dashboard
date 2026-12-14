import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'

const DEV_ENV_FILES = ['.env.development.local', '.env.local', '.env.development', '.env']

function readOptionalEnvFile(fileName: string): string | undefined {
  try {
    return readFileSync(fileName, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error('Development environment files could not be checked.')
  }
}

export function assertDevelopmentEnvIsolated(
  env: Record<string, string | undefined>,
  readEnvFile: (fileName: string) => string | undefined = readOptionalEnvFile,
): void {
  const hasUnsafeSetting = (values: Record<string, string | undefined>) =>
    Object.keys(values).some((key) => ['DATABASE_URL', 'DOTENV_CONFIG_PATH'].includes(key.toUpperCase()) && values[key] !== undefined)

  if (hasUnsafeSetting(env)) {
    throw new Error('Development must start without a Production DATABASE_URL or custom dotenv path.')
  }
  for (const fileName of DEV_ENV_FILES) {
    const contents = readEnvFile(fileName)
    if (contents !== undefined && hasUnsafeSetting(parse(contents))) {
      throw new Error('Development must start in an isolated workspace without unsafe environment settings.')
    }
  }
}