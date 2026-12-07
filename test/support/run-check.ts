import type { Fields, Fixture, HostedAction, Inputs, Job } from './helpers.ts'
import type { Execution } from './run-composite.ts'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { evaluateExpression, interpolate, resolveFields } from './expressions.ts'
import { output, runStep, workflow } from './helpers.ts'
import { composite } from './run-composite.ts'

interface CheckContext {
  ref?: string
  event_name?: string
  event?: Record<string, unknown>
  check_run_id?: number
}
interface CheckResult {
  status: number | null
  outputs: Fields
  logs: string
  steps: { name: string, status: string, conclusion: string }[]
}
// Execute the shipped check job, replacing only hosted checkout/tool/artifact APIs.
// This supports the expressions used by check.yml, not general Actions scheduling.
export function check(project: Fixture, supplied: Inputs = {}, hosted: HostedAction = () => ({}), context: CheckContext = {}, env: NodeJS.ProcessEnv = {}): CheckResult {
  const kind = supplied.task === 'artifact'
    ? 'artifact'
    : 'check'
  const definition = workflow(kind)
  const sha = project.git('rev-parse', 'HEAD')
  const inputs = {
    ...Object.fromEntries(Object.entries(definition.on.workflow_call.inputs).map(([key, value]) => [key, value.default])),
    ...supplied,
  }
  // Reusable workflow calls pass typed boolean inputs.
  for (const [key, field] of Object.entries(definition.on.workflow_call.inputs)) {
    if (field.type === 'boolean' && typeof inputs[key] === 'string')
      inputs[key] = inputs[key] === 'true'
  }
  const github = {
    sha,
    token: '',
    ref_type: context.ref?.startsWith('refs/tags/')
      ? 'tag'
      : 'branch',
    ...context,
    event: {
      before: '',
      pull_request: {
        base: { sha: '' },
      },
      ...context.event,
    },
  }
  const needs: Record<string, { result: string, outputs: Fields }> = {}
  const scope = {
    inputs,
    github,
    needs,
    failure: () => false,
    cancelled: () => false,
  }
  const environment = {
    ...env,
    GITHUB_SHA: sha,
    GITHUB_EVENT_NAME: github.event_name,
    GITHUB_REF: github.ref,
    FIXTURE_CHECK_RUN_ID: context.check_run_id?.toString(),
  }
  const history = definition.jobs.history
  if (history) {
    needs.history = {
      result: 'skipped',
      outputs: { ctx: '' },
    }
    if (evaluateExpression(history.if, scope)) {
      const prepared = runJob(history, project, scope, environment, hosted)
      if (prepared.status !== 0)
        return { ...prepared, outputs: {} }
      needs.history = { result: 'success', outputs: prepared.outputs }
    }
  }
  const job = definition.jobs[kind]
  if (job.if && !evaluateExpression(job.if, scope)) {
    const jobs = {
      ...needs,
      [kind]: {
        result: 'skipped',
        outputs: new Proxy({}, {
          get: () => '',
        }),
      },
    }
    const outputs = Object.fromEntries(Object.entries(definition.on.workflow_call.outputs).map(([key, field]) => [
      key,
      String(evaluateExpression(field.value, { jobs })),
    ]))
    return {
      status: 0,
      logs: '',
      steps: [],
      outputs,
    }
  }
  return runJob(job, project, scope, environment, hosted)
}

export function runJob(job: Job, project: Fixture, context: object, environment: NodeJS.ProcessEnv, hosted: HostedAction): CheckResult {
  const steps: Record<string, { outputs: Fields, outcome: string }> = {}
  const fields = (values: Fields = {}): Fields => new Proxy(values, {
    get: (target, key: string) => target[key] ?? '',
  })
  const scope = { ...context, steps }
  const executedSteps = []
  for (const step of job.steps) {
    if (step.if && !evaluateExpression(step.if, scope)) {
      if (step.id) {
        steps[step.id] = {
          outputs: fields(),
          outcome: 'skipped',
        }
      }
      continue
    }
    let result: Execution
    if (step.uses?.startsWith('$/actions/')) {
      result = composite(step.uses.slice('$/actions/'.length), project.cwd, resolveFields(step.with, scope), {
        ...environment,
        ...resolveFields(step.env, scope),
      }, hosted)
    }
    else if (step.uses) {
      hosted(step.uses, resolveFields(step.with, scope))
      result = { status: 0, outputs: {}, logs: '' }
    }
    else {
      const outputPath = join(project.cwd, '.git', 'job-step-output')
      writeFileSync(outputPath, '')
      const executed = runStep(step.run, join(project.cwd, interpolate(step['working-directory'] || '.', scope)), {
        ...environment,
        ...resolveFields(step.env, scope),
        GITHUB_OUTPUT: outputPath,
      })
      result = {
        status: executed.status,
        logs: output(executed),
        outputs: Object.fromEntries(readFileSync(outputPath, 'utf8').trimEnd().split('\n').filter(Boolean).map(line => [
          line.slice(0, line.indexOf('=')),
          line.slice(line.indexOf('=') + 1),
        ])),
      }
    }
    if (result.status !== 0 && !step['continue-on-error']) {
      if (step.id) {
        steps[step.id] = {
          outputs: fields(result.outputs),
          outcome: 'failure',
        }
      }
      // Earlier steps can still supply job outputs when a later step fails.
      for (const { id } of job.steps) {
        if (id && !steps[id]) {
          steps[id] = {
            outputs: fields(),
            outcome: 'skipped',
          }
        }
      }
      const outputs = Object.entries(resolveFields(job.outputs, scope)).filter(([, value]) => value !== '')
      return {
        ...result,
        steps: executedSteps,
        outputs: Object.fromEntries(outputs),
      }
    }
    executedSteps.push({
      name: interpolate(step.name || step.id || step.uses, scope),
      status: 'completed',
      conclusion: 'success',
    })
    Object.assign(environment, result.environment)
    if (step.id) {
      steps[step.id] = {
        outputs: fields(result.outputs),
        outcome: result.status === 0
          ? 'success'
          : 'failure',
      }
    }
  }
  return {
    status: 0,
    logs: '',
    outputs: resolveFields(job.outputs, scope),
    steps: executedSteps,
  }
}
