export function required(env: NodeJS.ProcessEnv, key: string) {
  const value = env[key]
  if (value === undefined)
    throw new Error(`Missing environment variable: ${key}`)
  return value
}
