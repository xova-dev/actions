import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import process from 'node:process'

export function git(...args: string[]) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

export function assertClean() {
  git('diff', '--quiet', '--no-ext-diff')
  git('diff', '--cached', '--quiet', '--no-ext-diff')
}

export function sha(value: string | undefined) {
  if (!value || !/^[0-9a-f]{40}$/.test(value))
    throw new Error('An exact source SHA is required.')
  return value
}

export function source(env: NodeJS.ProcessEnv) {
  assertClean()
  const head = git('rev-parse', 'HEAD')
  if (head !== sha(env.EXPECTED_SHA))
    throw new Error('Checkout differs from the selected source.')
  return { 'source-sha': head }
}

export function configPaths(file: string) {
  if (!file.trim())
    throw new Error('config-file must select a tracked project JSON file.')
  const root = realpathSync(process.cwd())
  const selected = resolve(root, file)
  const paths = [
    relative(root, selected),
    relative(root, realpathSync(selected)),
  ]
  if (paths.some(path => !path || path === '..' || path.startsWith('../') || isAbsolute(path)))
    throw new Error('Project configuration must be inside the checked repository.')
  git('--literal-pathspecs', 'ls-files', '--error-unmatch', '--', ...paths)
  return paths
}
