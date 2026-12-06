import { join } from 'node:path'
import { composite } from './composite.mjs'
import { evaluateExpression, interpolate, resolveFields } from './expressions.mjs'
import { output, runStep, workflow } from './helpers.mjs'

// Execute the shipped check job, replacing only hosted checkout/tool/artifact APIs.
// This supports the expressions used by check.yml, not general Actions scheduling.
export function check(project, supplied = {}, hosted = () => ({}), context = {}) {
  const definition = workflow('check')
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
  const needs = {}
  const scope = {
    inputs,
    github,
    needs,
    failure: () => false,
    cancelled: () => false,
  }
  const environment = {
    GITHUB_SHA: sha,
    GITHUB_EVENT_NAME: github.event_name,
    GITHUB_REF: github.ref,
    FIXTURE_CHECK_RUN_ID: context.check_run_id,
  }
  for (const id of ['target', 'history', 'select']) {
    const job = definition.jobs[id]
    const ready = !job.needs || needs[job.needs].result === 'success'
    if (ready && evaluateExpression(job.if, scope)) {
      const result = runJob(job, project, scope, environment, hosted)
      if (result.status !== 0)
        return result
      needs[id] = { result: 'success', outputs: result.outputs }
    }
    else {
      needs[id] = {
        result: 'skipped',
        outputs: Object.fromEntries(Object.keys(job.outputs).map(key => [key, ''])),
      }
    }
  }
  if (!evaluateExpression(definition.jobs.check.if, scope)) {
    const jobs = {
      ...needs,
      check: {
        outputs: Object.fromEntries(Object.keys(definition.jobs.check.outputs).map(key => [key, ''])),
      },
    }
    const outputs = Object.fromEntries(Object.entries(definition.on.workflow_call.outputs).map(([key, item]) => [
      key,
      evaluateExpression(item.value, { jobs }),
    ]))
    return { status: 0, outputs, steps: [] }
  }
  return runJob(definition.jobs.check, project, scope, environment, hosted)
}

function runJob(job, project, context, environment, hosted) {
  const steps = {}
  const scope = { ...context, steps }
  const executedSteps = []
  for (const step of job.steps) {
    if (step.if && !evaluateExpression(step.if, scope)) {
      if (step.id)
        steps[step.id] = { outputs: {} }
      continue
    }
    let result
    if (step.uses?.startsWith('$/actions/')) {
      result = composite(step.uses.slice('$/actions/'.length), project.cwd, resolveFields(step.with, scope), environment, hosted)
    }
    else if (step.uses) {
      hosted(step.uses, resolveFields(step.with, scope))
      result = { status: 0, outputs: {} }
    }
    else {
      const executed = runStep(step.run, join(project.cwd, interpolate(step['working-directory'] || '.', scope)), {
        ...environment,
        ...resolveFields(step.env, scope),
      })
      result = {
        status: executed.status,
        logs: output(executed),
        outputs: {},
      }
    }
    if (result.status !== 0) {
      // Earlier steps can still supply job outputs when a later step fails.
      for (const { id } of job.steps) {
        if (id && !steps[id]) {
          steps[id] = {
            outputs: new Proxy({}, {
              get: () => '',
            }),
          }
        }
      }
      const outputs = Object.entries(resolveFields(job.outputs, scope)).filter(([, value]) => value !== '')
      return {
        ...result,
        outputs: Object.fromEntries(outputs),
      }
    }
    executedSteps.push({
      name: interpolate(step.name || step.id || step.uses, scope),
      status: 'completed',
      conclusion: 'success',
    })
    Object.assign(environment, result.environment)
    if (step.id)
      steps[step.id] = { outputs: result.outputs }
  }
  return {
    status: 0,
    outputs: resolveFields(job.outputs, scope),
    steps: executedSteps,
  }
}
