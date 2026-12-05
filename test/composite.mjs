import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { evaluateExpression, interpolate, resolveFields } from './expressions.mjs'
import { action, output, root, runStep } from './helpers.mjs'

// Execute shipped steps; the caller supplies tools and substitutes hosted APIs.
export function composite(name, cwd, supplied = {}, env = {}, external = () => ({})) {
  const definition = action(name)
  const inputs = Object.fromEntries(Object.entries(definition.inputs || {}).map(([key, value]) => [key, value.default ?? '']))
  Object.assign(inputs, supplied)
  const temporary = env.RUNNER_TEMP || join(cwd, 'runner')
  mkdirSync(temporary, { recursive: true })
  const context = {
    inputs,
    steps: {},
    runner: { temp: temporary, os: 'fixture-os', arch: 'fixture-arch' },
    github: {
      action_path: join(root, 'actions', name),
      workspace: cwd,
      job: 'fixture',
      token: 'fixture-token',
    },
  }
  // Substitute GitHub's expression/hash service, not the cache actions themselves.
  context.job = { check_run_id: env.FIXTURE_CHECK_RUN_ID || 100 }
  context.hashFiles = (...patterns) => {
    const files = [
      ...new Set(patterns.flatMap(pattern => [
        ...globSync(pattern, { cwd }),
      ])),
    ].sort()
    return files.length
      ? createHash('sha256').update(Buffer.concat(files.map(file => readFileSync(join(cwd, file))))).digest('hex')
      : ''
  }
  const environment = {}
  const environmentPath = join(temporary, `environment-${name}`)
  writeFileSync(environmentPath, '')
  let logs = ''
  for (const [index, item] of definition.runs.steps.entries()) {
    if (item.if && !evaluateExpression(item.if, context)) {
      // Actions resolves references to outputs of skipped steps to an empty string.
      if (item.id) {
        context.steps[item.id] = {
          outputs: new Proxy({}, {
            get: () => '',
          }),
        }
      }
      continue
    }
    let fields
    if (item.uses?.startsWith('$/actions/')) {
      const nestedInputs = resolveFields(item.with, context)
      const nested = composite(item.uses.slice('$/actions/'.length), cwd, nestedInputs, {
        ...env,
        ...environment,
      }, external)
      logs += nested.logs
      if (nested.status !== 0)
        return { status: nested.status, logs, outputs: {} }
      Object.assign(environment, nested.environment)
      fields = nested.outputs
    }
    else if (item.uses) {
      fields = external(item.uses, resolveFields(item.with, context))
      if (item.uses.startsWith('actions/upload-artifact@'))
        fields = { 'artifact-id': '123', ...fields }
    }
    else {
      const directory = resolve(cwd, interpolate(item['working-directory'] || '.', context))
      const outputPath = join(temporary, `output-${name}-${index}`)
      writeFileSync(outputPath, '')
      const stepEnv = resolveFields(item.env, context)
      const result = runStep(item.run, directory, {
        ...env,
        ...environment,
        ...stepEnv,
        GITHUB_OUTPUT: outputPath,
        GITHUB_ENV: environmentPath,
        RUNNER_TEMP: temporary,
      })
      logs += output(result)
      if (result.status !== 0)
        return { status: result.status, logs, outputs: {} }
      fields = Object.fromEntries(readFileSync(outputPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
        const equals = line.indexOf('=')
        return [
          line.slice(0, equals),
          line.slice(equals + 1),
        ]
      }))
      for (const line of readFileSync(environmentPath, 'utf8').trim().split('\n').filter(Boolean)) {
        const equals = line.indexOf('=')
        environment[line.slice(0, equals)] = line.slice(equals + 1)
      }
    }
    if (item.id)
      context.steps[item.id] = { outputs: fields }
  }
  return {
    status: 0,
    logs,
    environment,
    outputs: Object.fromEntries(Object.entries(definition.outputs || {}).map(([key, value]) => [
      key,
      interpolate(value.value, context),
    ])),
  }
}
