import { execFileSync } from 'node:child_process'
import { branchEligibility } from './branch-deployment.mjs'
import { sha } from './git.mjs'

export function checkDeploymentEligibility(env) {
  if (!['always', 'latest-stable'].includes(env.DEPLOYMENT_POLICY))
    throw new Error('Unknown deployment policy.')
  if (env.RELEASE_TAG) {
    return checkReleaseEligibility({
      ...env,
      LATEST_ONLY: String(env.DEPLOYMENT_POLICY === 'latest-stable'),
    })
  }
  if (env.BRANCH)
    return branchEligibility(env)
  if (env.DEPLOYMENT_POLICY !== 'always')
    throw new Error('The latest-stable deployment policy requires a release tag.')
  sha(env.EXPECTED_SHA)
  return { eligible: 'true' }
}

export function checkReleaseEligibility(env) {
  if (!env.RELEASE_TAG || !/^[0-9a-f]{40}$/.test(env.EXPECTED_SHA || '') || !env.GITHUB_REPOSITORY)
    throw new Error('A release tag, exact source SHA and repository are required.')
  const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${env.GITHUB_REPOSITORY}/${path}`], { encoding: 'utf8' }))
  const selected = api(`releases/tags/${encodeURIComponent(env.RELEASE_TAG)}`)
  if (selected.tag_name !== env.RELEASE_TAG || selected.prerelease !== false || selected.draft !== false)
    return { eligible: 'false' }
  if (env.LATEST_ONLY !== 'false') {
    const latest = api('releases/latest')
    if (latest.tag_name !== env.RELEASE_TAG || latest.prerelease || latest.draft)
      return { eligible: 'false' }
  }
  const commit = api(`commits/${encodeURIComponent(`refs/tags/${env.RELEASE_TAG}`)}`).sha
  if (commit !== env.EXPECTED_SHA)
    throw new Error('The release tag differs from the selected source SHA.')
  return { eligible: 'true' }
}
