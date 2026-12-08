import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { readProject } from './context.ts'
import { createPlan } from './plan.ts'
import { readPrevious } from './previous.ts'

const input = (key: string) => process.env[`INPUT_${key.toUpperCase()}`] ?? ''
try {
  const task = input('task')
  const detect = input('detect-changes') === 'true'
  const env = {
    ...process.env,
    EXPECTED_SHA: input('expected-sha'),
  }
  const project = readProject(env, input('config-file'), task, input('require-reachable') === 'true')
  const previous = readPrevious(project, task, detect, input('base-sha'), env)
  const plan = createPlan(project, previous, task, detect)
  const ctx = {
    source: project.source,
    previous,
    plan,
    setup: project.setup,
    config: project.config,
  }
  appendFileSync(process.env.GITHUB_OUTPUT!, `ctx=${JSON.stringify(ctx)}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [`Source \`${project.source.sha}\` · Config \`${project.source.file}\``]
    if (plan.check) {
      lines.push(`Checks: **${plan.check.mode}** — ${plan.check.reason}`)
      const jobs = []
      if (plan.check.selected.base)
        jobs.push('base')
      if (plan.check.selected.matrix)
        jobs.push('matrix')
      const matrixNote = plan.check.full.matrix ? 'matrix skipped for this plan' : 'matrix not configured'
      lines.push(`Planned check jobs: ${jobs.join(', ')}${plan.check.selected.matrix
        ? ''
        : ` (${matrixNote})`}`)
    }
    if (plan.artifact)
      lines.push(`Artifact: **${plan.artifact.required ? 'build' : 'skip'}** — ${plan.artifact.reason}`)
    if (previous.deployment.status === 'unknown' || previous.deployment.status === 'confirmed') {
      lines.push(`Deployment baseline: ${previous.deployment.status === 'confirmed'
        ? previous.deployment.sha
        : 'unconfirmed'}`)
    }
    const delivery = []
    if (plan.publish)
      delivery.push('publish')
    if (task === 'deploy' || ((task === 'ci' || task === 'tag') && plan.deploy && plan.artifact?.required))
      delivery.push('deploy')
    if (delivery.length)
      lines.push(`Planned delivery stages: ${delivery.join(', ')}`)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n\n')}\n`)
  }
}
catch (error) {
  console.error(error instanceof Error
    ? error.message
    : String(error))
  process.exitCode = 1
}
