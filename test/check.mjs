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
  const steps = {}
  const github = {
    sha,
    ...context,
    event: {
      before: '',
      pull_request: {
        base: { sha: '' },
      },
      ...context.event,
    },
  }
  const scope = { inputs, steps, github }
  const environment = {
    GITHUB_SHA: sha,
    GITHUB_EVENT_NAME: github.event_name,
    GITHUB_REF: github.ref,
    FIXTURE_CHECK_RUN_ID: context.check_run_id,
  }
  const executedSteps = []
  for (const step of definition.jobs.check.steps) {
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
      for (const { id } of definition.jobs.check.steps) {
        if (id && !steps[id]) {
          steps[id] = {
            outputs: new Proxy({}, {
              get: () => '',
            }),
          }
        }
      }
      const outputs = Object.entries(resolveFields(definition.jobs.check.outputs, scope)).filter(([, value]) => value !== '')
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
    outputs: resolveFields(definition.jobs.check.outputs, scope),
    steps: executedSteps,
  }
}
