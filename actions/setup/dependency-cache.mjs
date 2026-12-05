import { execFileSync } from 'node:child_process'
import { appendFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { literalPattern } from './cache-pattern.mjs'

function detectLockfile(pnpmAvailable) {
  const directory = relative(realpathSync(process.env.CHECKOUT), process.cwd())
  if (directory === '..' || directory.startsWith(`..${sep}`) || isAbsolute(directory))
    return {}
  const isFile = file => statSync(file, { throwIfNoEntry: false })?.isFile()
  const npm = ['npm-shrinkwrap.json', 'package-lock.json'].find(isFile)
  const pnpm = isFile('pnpm-lock.yaml')
  if (npm && !pnpm)
    return { npm: `./${literalPattern(join(directory, npm))}` }
  if (pnpm && !npm && pnpmAvailable)
    return { pnpm: `./${literalPattern(join(directory, 'pnpm-lock.yaml'))}` }
  return {}
}

const mode = process.argv[2]
if (mode === 'detect') {
  const cache = detectLockfile(process.argv[3])
  appendFileSync(process.env.GITHUB_OUTPUT, `cache=${JSON.stringify(cache)}\n`)
}
else {
  if (!process.env.LOCK_HASH)
    throw new Error(`No lockfile matched the configured ${mode} cache pattern.`)
  const args = mode === 'npm'
    ? ['config', 'get', 'cache']
    : ['store', 'path', '--silent']
  const directory = execFileSync(mode, args, { encoding: 'utf8' }).trim()
  if (!isAbsolute(directory) || /[\r\n]/.test(directory))
    throw new Error(`Invalid ${mode} cache directory.`)
  if (mode === 'npm')
    appendFileSync(process.env.GITHUB_ENV, `NPM_CONFIG_CACHE=${directory}\n`)
  // Retain setup-node's cache key for projects already using the same directory.
  const key = `node-cache-${process.env.CACHE_OS}-${process.arch}-${mode}-${process.env.LOCK_HASH}`
  appendFileSync(process.env.GITHUB_OUTPUT, `path=${literalPattern(directory)}\nkey=${key}\n`)
}
