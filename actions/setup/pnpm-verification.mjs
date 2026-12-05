import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import process from 'node:process'
import { literalPattern } from './cache-pattern.mjs'

function records(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat)
    return []
  if (stat.isFile())
    return readFileSync(path, 'utf8').split('\n').filter(Boolean)
}

function digest(lines) {
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

function prepare() {
  if (!process.env.LOCK_HASH)
    return
  const result = spawnSync('pnpm', ['cache', 'path'], { encoding: 'utf8' })
  if (result.status !== 0)
    return
  // pnpm may print a warning first, or usage text on versions without this command.
  const directory = result.stdout.trim().split(/\r?\n/).at(-1)
  if (!isAbsolute(directory) || /[\r\n]/.test(directory))
    return
  const path = join(directory, 'lockfile-verified.jsonl')
  const before = records(path)
  if (before) {
    appendFileSync(process.env.GITHUB_OUTPUT, `path=${path}\npattern=${literalPattern(path)}\nhash=${process.env.LOCK_HASH}\ncount=${before.length}\ndigest=${digest(before)}\n`)
  }
}

// Match pnpm/setup's install boundary: all earlier records survive and at most
// one new verdict appears. Skip saving if pnpm compacted or removed the log.
function check() {
  const after = records(process.env.LOG_PATH)
  const count = Number(process.env.PRIOR_COUNT)
  if (!after?.length || after.length < count || after.length > count + 1
    || digest(after.slice(0, count)) !== process.env.PRIOR_DIGEST) {
    return
  }
  appendFileSync(process.env.GITHUB_OUTPUT, 'save=true\n')
}

try {
  if (process.argv[2] === 'prepare')
    prepare()
  else check()
}
catch (error) {
  console.warn(`Skipping pnpm verification log cache (${error.code || error.name}).`)
}
