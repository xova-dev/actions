import assert from 'node:assert/strict'

export const sha = 'a'.repeat(40)
export const env = {
  EXPECTED_SHA: sha,
  GITHUB_SHA: sha,
  GITHUB_REPOSITORY: 'fixture/project',
  GITHUB_RUN_ID: '99',
  CI_WORKFLOW: '.github/workflows/ci.yml',
  CONFIG_FILE: '.github/xova.json',
  CI_WAIT_SECONDS: '0',
}
const base = 'repos/fixture/project/actions/'
export const runsPath = `${base}workflows/ci.yml/runs?head_sha=${sha}&per_page=100`
export const runPath = `${base}runs/42`
export const jobsPath = `${runPath}/attempts/1/jobs?per_page=100`
export function passedRun() {
  return {
    id: 42,
    run_attempt: 1,
    head_sha: sha,
    path: '.github/workflows/ci.yml',
    repository: { full_name: 'fixture/project' },
    head_repository: { full_name: 'fixture/project' },
    event: 'push',
    status: 'completed',
    conclusion: 'success',
  }
}
export function passedJob() {
  return {
    run_id: 42,
    run_attempt: 1,
    head_sha: sha,
    status: 'completed',
    conclusion: 'success',
    steps: [
      { name: `Full code checks (.github/xova.json) at ${sha}`, status: 'completed', conclusion: 'success' },
    ],
  }
}

export function responses(overrides: Record<string, unknown> = {}) {
  const calls: { path: string, paginated: boolean }[] = []
  const values: Record<string, unknown> = {
    [runsPath]: [
      {
        workflow_runs: [
          passedRun(),
        ],
      },
    ],
    [runPath]: passedRun(),
    [jobsPath]: [
      {
        jobs: [
          passedJob(),
        ],
      },
    ],
    ...overrides,
  }
  const api = <T>(path: string, paginated = false): T => {
    calls.push({ path, paginated })
    assert.ok(path in values, `Unexpected CI API request: ${path}`)
    const value = values[path]
    if (value instanceof Error)
      throw value
    return structuredClone(typeof value === 'function'
      ? value()
      : value) as T
  }
  return { api, calls }
}
