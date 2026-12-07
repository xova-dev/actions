import { execFileSync } from 'node:child_process'
import { branchEligibility } from './branch-deployment.ts'
import { sha } from './git.ts'

interface Release { tag_name: string, prerelease: boolean, draft: boolean }

export function checkDeploymentEligibility(env: NodeJS.ProcessEnv) {
  if (!['always', 'latest-stable'].includes(env.DEPLOYMENT_POLICY || ''))
    throw new Error('Unknown deployment policy.')
  if (env.RELEASE_TAG) {
    return checkReleaseEligibility(env)
  }
  if (env.BRANCH)
    return branchEligibility(env)
  if (env.DEPLOYMENT_POLICY !== 'always')
    throw new Error('The latest-stable deployment policy requires a release tag.')
  sha(env.EXPECTED_SHA)
  return { eligible: 'true' }
}

function checkReleaseEligibility(env: NodeJS.ProcessEnv) {
  if (!env.RELEASE_TAG || !/^[0-9a-f]{40}$/.test(env.EXPECTED_SHA || '') || !env.GITHUB_REPOSITORY)
    throw new Error('A release tag, exact source SHA and repository are required.')
  const api = <T>(path: string): T => JSON.parse(execFileSync('gh', ['api', `repos/${env.GITHUB_REPOSITORY}/${path}`], { encoding: 'utf8' }))
  const selected = api<Release>(`releases/tags/${encodeURIComponent(env.RELEASE_TAG)}`)
  if (selected.tag_name !== env.RELEASE_TAG || selected.prerelease !== false || selected.draft !== false)
    return { eligible: 'false' }
  if (env.DEPLOYMENT_POLICY === 'latest-stable') {
    const latest = api<Release>('releases/latest')
    if (latest.tag_name !== env.RELEASE_TAG || latest.prerelease || latest.draft)
      return { eligible: 'false' }
  }
  const commit = api<{ sha: string }>(`commits/${encodeURIComponent(`refs/tags/${env.RELEASE_TAG}`)}`).sha
  if (commit !== env.EXPECTED_SHA)
    throw new Error('The release tag differs from the selected source SHA.')
  return { eligible: 'true' }
}
