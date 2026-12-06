import { execFileSync } from 'node:child_process'
import { sha } from './git.mjs'

function github(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', timeout: 30000 }))
}

export function branchEligibility(env, api = github) {
  const candidate = sha(env.EXPECTED_SHA)
  if (!env.BRANCH || env.GITHUB_REF !== `refs/heads/${env.BRANCH}` || env.GITHUB_SHA !== candidate)
    throw new Error('Branch deployment requires the native event SHA on the configured branch.')
  const ref = api(`repos/${env.GITHUB_REPOSITORY}/git/ref/heads/${encodeURIComponent(env.BRANCH)}`)
  return {
    eligible: String(sha(ref.object.sha) === candidate),
  }
}

export function readDeploymentHistory(env) {
  try {
    return {
      'base-sha': deployedSource(env),
    }
  }
  catch (error) {
    // GitHub also returns 403 for rate limits. Only a token permission denial is optional.
    if (!/^gh: Resource not accessible by integration \(HTTP 403\)$/m.test(error.stderr))
      throw error
    console.log('::warning::The workflow token cannot read deployment history. Running a full artifact build. Grant deployments: read and actions: read for selective builds.')
    return { 'base-sha': '' }
  }
}

function deployedSource(env) {
  const repository = env.GITHUB_REPOSITORY
  const base = `repos/${repository}`
  const environment = env.DEPLOYMENT_ENVIRONMENT || (env.PROVIDER === 'github-pages'
    ? 'github-pages'
    : 'docs-production')
  const [deployment] = github(`${base}/deployments?environment=${encodeURIComponent(environment)}&per_page=1`)
  if (!deployment || deployment.environment !== environment || deployment.task !== 'deploy')
    return ''
  const [status] = github(`${base}/deployments/${deployment.id}/statuses?per_page=1`)
  if (status?.state !== 'success')
    return ''
  // A stale deployment can finish green with every upload step skipped.
  const prefix = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repository}/actions/runs/`
  const match = status.log_url?.startsWith(prefix) && /^(\d+)\/job\/(\d+)$/.exec(status.log_url.slice(prefix.length))
  if (!match)
    return ''
  let job
  try {
    job = github(`${base}/actions/jobs/${match[2]}`)
  }
  catch (error) {
    // A deployment may outlive its Actions run.
    if (String(error.stderr).includes('HTTP 404'))
      return ''
    throw error
  }
  const stepName = `Deploy ${env.CONFIG_FILE} to ${env.PROVIDER} at ${deployment.sha}`
  return job.conclusion === 'success' && job.head_sha === deployment.sha && job.steps.some(step => step.name === stepName && step.conclusion === 'success')
    ? sha(deployment.sha)
    : ''
}
