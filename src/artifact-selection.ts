import { appendFileSync } from 'node:fs'
import { readDeploymentHistory } from './branch-deployment.ts'
import { required } from './env.ts'
import { configPaths, git, source } from './git.ts'

export function comparison(base: string, pr: boolean) {
  if (!/^[\da-f]{40}$/.test(base) || /^0+$/.test(base))
    return ''
  try {
    const commit = git('rev-parse', '--verify', '--quiet', `${base}^{commit}`)
    return pr
      ? git('merge-base', commit, 'HEAD')
      : commit
  }
  catch (error) {
    if ((error as { status?: number }).status === 1)
      return ''
    throw error
  }
}

export function buildDecision(paths: string[], patterns: string[] | undefined, base: string) {
  if (!patterns?.length || !base)
    return { required: true, reason: 'No selective paths or usable baseline' }
  try {
    git('diff', '--quiet', '--no-ext-diff', '--no-renames', base, 'HEAD', '--', ...paths.map(path => `:(top,literal)${path}`), ...patterns.map(path => `:(top,glob)${path}`))
    return { required: false, reason: 'No configured build input changed' }
  }
  catch (error) {
    if ((error as { status?: number }).status !== 1)
      throw error
    return { required: true, reason: 'A configured build input changed' }
  }
}

export function selectDeploymentBuild(env: NodeJS.ProcessEnv) {
  source(env)
  const paths = configPaths(required(env, 'CONFIG_FILE'))
  const patterns: string[] = JSON.parse(required(env, 'BUILD_PATHS'))
  const baseline = readDeploymentHistory(env)['base-sha']
  const decision = buildDecision(paths, patterns, comparison(baseline, false))
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, `Deployment baseline: ${baseline || 'unconfirmed'}\n\nArtifact: **${decision.required ? 'build' : 'skip'}** — ${decision.reason}\n`)
  return { required: decision.required }
}
