import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, matchesGlob, relative, resolve } from 'node:path'
import process from 'node:process'
import { parseProjectConfig, workflowPlan } from '../dist/project-config.mjs'
import { git, source } from './git.mjs'

function artifactBase(env, artifact) {
  const pullRequest = env.GITHUB_EVENT_NAME === 'pull_request'
  const base = env.BASE_SHA
  if (!pullRequest && env.GITHUB_EVENT_NAME !== 'push' && env.GITHUB_REF !== `refs/heads/${artifact['deployment-branch']}`)
    return ''
  if (!/^[0-9a-f]{40}$/.test(base || '') || /^0+$/.test(base))
    return ''
  try {
    const commit = git('rev-parse', '--verify', '--quiet', `${base}^{commit}`)
    return pullRequest
      ? git('merge-base', commit, 'HEAD')
      : commit
  }
  catch (error) {
    // Git exits 1 for a missing commit or histories with no common ancestor.
    if (error.status === 1)
      return ''
    throw error
  }
}

// Configuration is data from the checked source, never an imported JS module.
export function projectConfig(env) {
  const identity = source(env)
  if (env.REQUIRE_REACHABLE === 'true' && !git('for-each-ref', '--count=1', '--contains=HEAD', '--format=%(refname)', 'refs/remotes/origin/', 'refs/tags/'))
    throw new Error('The selected commit must be reachable from a branch or tag in this repository.')
  if (!env.CONFIG_FILE?.trim())
    throw new Error('config-file must select a tracked project JSON file.')
  const root = realpathSync(process.cwd())
  const selected = resolve(root, env.CONFIG_FILE)
  const path = relative(root, realpathSync(selected))
  if (!path || path === '..' || path.startsWith('../') || isAbsolute(path))
    throw new Error('Project configuration must be inside the checked repository.')
  git('--literal-pathspecs', 'ls-files', '--error-unmatch', '--', path, relative(root, selected))
  const input = JSON.parse(readFileSync(resolve(root, path), 'utf8'))
  const config = parseProjectConfig(input, env.PROJECT_TASK)
  const { code } = config
  let fullCodeCheckRequired = true
  // This optimization belongs only to ordinary code checks. Releases never use it.
  if (env.PROJECT_TASK === 'code' && env.DETECT_CHANGES === 'true' && code['docs-only-command'].trim()
    && ['push', 'pull_request'].includes(env.GITHUB_EVENT_NAME) && !env.GITHUB_REF?.startsWith('refs/tags/')
    && code['docs-only-paths'].length && /^[0-9a-f]{40}$/.test(env.BASE_SHA || '') && !/^0+$/.test(env.BASE_SHA)) {
    try {
      const range = env.GITHUB_EVENT_NAME === 'pull_request'
        ? `${env.BASE_SHA}...HEAD`
        : `${env.BASE_SHA}..HEAD`
      const files = execFileSync('git', [
        'diff',
        '--name-only',
        '--no-renames',
        '-z',
        range,
      ], { encoding: 'utf8' }).split('\0').filter(Boolean)
      fullCodeCheckRequired = files.length === 0 || !files.every(file => file !== path && file !== relative(root, selected)
        && code['docs-only-paths'].some(pattern => matchesGlob(file, pattern)))
    }
    catch {
      // An unavailable base must run the full checks, never silently skip them.
      fullCodeCheckRequired = true
    }
  }
  const artifact = env.PROJECT_TASK === 'artifact'
  let buildRequired = true
  if (artifact && env.DETECT_CHANGES === 'true' && config.artifact['build-paths']?.length
    && !env.GITHUB_REF?.startsWith('refs/tags/')) {
    const from = artifactBase(env, config.artifact)
    if (from) {
      const patterns = config.artifact['build-paths'].map(pattern => `:(top,glob)${pattern}`)
      try {
        git('diff', '--quiet', '--no-ext-diff', '--no-renames', from, 'HEAD', '--', `:(top,literal)${path}`, `:(top,literal)${relative(root, selected)}`, ...patterns)
        buildRequired = false
      }
      catch (error) {
        // A quiet diff exits 1 when it finds a matching change.
        if (error.status !== 1)
          throw error
      }
    }
  }
  const install = artifact ? config.artifact : config.setup
  const detectCache = (artifact || env.PROJECT_TASK === 'code') && !input.setup?.cache && !(artifact && input.artifact?.cache)
  const setup = {
    ...config.setup,
    'install-command': install['install-command'],
    'working-directory': install['working-directory'],
    'cache': detectCache ? undefined : install.cache,
  }
  return {
    ...identity,
    'history-provider': artifact && config.artifact['build-paths']?.length && workflowPlan(input, config, 'ci', env.GITHUB_REF, env.GITHUB_EVENT_NAME).deploy
      ? config.artifact.provider
      : '',
    'plan': ['ci', 'tag'].includes(env.PROJECT_TASK)
      ? JSON.stringify(workflowPlan(input, config, env.PROJECT_TASK, env.GITHUB_REF, env.GITHUB_EVENT_NAME))
      : '',
    'config': JSON.stringify(config),
    'setup': JSON.stringify(setup),
    'artifact-build-required': artifact
      ? String(buildRequired)
      : '',
    'full-code-check-required': String(fullCodeCheckRequired),
  }
}
