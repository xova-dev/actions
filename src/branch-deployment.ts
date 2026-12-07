import { execFileSync } from 'node:child_process'
import { sha } from './git.ts'

interface Deployment {
  id: number
  environment: string
  task: string
  sha: string
}

interface DeploymentJob {
  conclusion: string | null
  head_sha: string
  steps: { name: string, conclusion: string | null }[]
}

function github<T>(path: string): T {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', timeout: 30000 }))
}

export function branchEligibility(env: NodeJS.ProcessEnv, api = github<{ object: { sha: string } }>) {
  const candidate = sha(env.EXPECTED_SHA)
  if (!env.BRANCH || env.GITHUB_REF !== `refs/heads/${env.BRANCH}` || env.GITHUB_SHA !== candidate)
    throw new Error('Branch deployment requires the native event SHA on the configured branch.')
  const ref = api(`repos/${env.GITHUB_REPOSITORY}/git/ref/heads/${encodeURIComponent(env.BRANCH)}`)
  return {
    eligible: String(sha(ref.object.sha) === candidate),
  }
}

export function readDeploymentHistory(env: NodeJS.ProcessEnv) {
  try {
    return {
      'base-sha': deployedSource(env),
    }
  }
  catch {
    // History is optional evidence. The deployment gate still checks the live branch head.
    console.log('::warning::Could not confirm deployment history. Running a full artifact build.')
    return { 'base-sha': '' }
  }
}

function deployedSource(env: NodeJS.ProcessEnv) {
  const repository = env.GITHUB_REPOSITORY
  const base = `repos/${repository}`
  const environment = env.DEPLOYMENT_ENVIRONMENT || (env.PROVIDER === 'github-pages'
    ? 'github-pages'
    : 'docs-production')
  const [deployment] = github<Deployment[]>(`${base}/deployments?environment=${encodeURIComponent(environment)}&per_page=1`)
  if (!deployment || deployment.environment !== environment || deployment.task !== 'deploy')
    return ''
  const [status] = github<{ state: string, log_url?: string }[]>(`${base}/deployments/${deployment.id}/statuses?per_page=1`)
  if (status?.state !== 'success')
    return ''
  // A stale deployment can finish green with every upload step skipped.
  const prefix = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repository}/actions/runs/`
  const match = status.log_url?.startsWith(prefix) && /^(\d+)\/job\/(\d+)$/.exec(status.log_url.slice(prefix.length))
  if (!match)
    return ''
  let job
  try {
    job = github<DeploymentJob>(`${base}/actions/jobs/${match[2]}`)
  }
  catch (error) {
    // A deployment may outlive its Actions run.
    if (String((error as { stderr?: string })?.stderr ?? '').includes('HTTP 404'))
      return ''
    throw error
  }
  const stepName = `Deploy ${env.CONFIG_FILE} to ${env.PROVIDER} at ${deployment.sha}`
  return job.conclusion === 'success' && job.head_sha === deployment.sha && job.steps.some(step => step.name === stepName && step.conclusion === 'success')
    ? sha(deployment.sha)
    : ''
}
