import type { Fields, HostedAction, Inputs } from './helpers.ts'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { evaluateExpression, interpolate, resolveFields } from './expressions.ts'
import { action, output, root, runStep } from './helpers.ts'

export interface Execution {
  status: number | null
  logs: string
  outputs: Fields
  environment?: Fields
}
// Execute shipped steps; the caller supplies tools and substitutes hosted APIs.
export function composite(name: string, cwd: string, supplied: Inputs = {}, env: NodeJS.ProcessEnv = {}, external: HostedAction = () => ({})): Execution {
  const definition = action(name)
  const inputs = Object.fromEntries(Object.entries(definition.inputs || {}).map(([key, value]) => [key, value.default ?? '']))
  Object.assign(inputs, supplied)
  const temporary = env.RUNNER_TEMP || join(cwd, 'runner')
  mkdirSync(temporary, { recursive: true })
  if (definition.runs.using === 'node24') {
    const outputPath = join(temporary, `output-${name}`)
    writeFileSync(outputPath, '')
    const result = runStep('"$ACTION_NODE" "$ACTION_MAIN"', cwd, {
      ...env,
      ...Object.fromEntries(Object.entries(inputs).map(([key, value]) => [
        `INPUT_${key.toUpperCase()}`,
        String(value),
      ])),
      GITHUB_STEP_SUMMARY: join(cwd, '.git', 'fixture-job-summary'),
      ACTION_MAIN: join(root, 'actions', name, definition.runs.main),
      ACTION_NODE: process.execPath,
      GITHUB_OUTPUT: outputPath,
    })
    const outputs = Object.fromEntries(readFileSync(outputPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
      const equals = line.indexOf('=')
      return [
        line.slice(0, equals),
        line.slice(equals + 1),
      ]
    }))
    return {
      status: result.status,
      logs: output(result),
      outputs,
    }
  }
  const context = {
    inputs,
    steps: {} as Record<string, { outputs: NodeJS.ProcessEnv }>,
    job: { check_run_id: env.FIXTURE_CHECK_RUN_ID || 100 },
    hashFiles,
    runner: { temp: temporary, os: 'fixture-os', arch: 'fixture-arch' },
    github: {
      action_path: join(root, 'actions', name),
      workspace: cwd,
      job: 'fixture',
      token: 'fixture-token',
    },
  }
  // Substitute GitHub's expression/hash service, not the cache actions themselves.
  function hashFiles(...patterns: string[]) {
    const files = [
      ...new Set(patterns.flatMap(pattern => pattern.split('\n')).flatMap(pattern => [
        ...globSync(pattern, { cwd }),
      ])),
    ].sort()
    return files.length
      ? createHash('sha256').update(Buffer.concat(files.map(file => readFileSync(join(cwd, file))))).digest('hex')
      : ''
  }
  const environment: Fields = {}
  const environmentPath = join(temporary, `environment-${name}`)
  writeFileSync(environmentPath, '')
  let logs = ''
  let status: number | null = 0
  for (const [index, item] of definition.runs.steps.entries()) {
    // Unset outputs resolve to an empty string, including after a failed step.
    const fields: Fields = {}
    if (item.id) {
      context.steps[item.id] = {
        outputs: new Proxy(fields, {
          get: (target, key: string) => target[key] ?? '',
        }),
      }
    }
    if (status !== 0 || (item.if && !evaluateExpression(item.if, context)))
      continue
    if (item.uses?.startsWith('$/actions/')) {
      const nestedInputs = resolveFields(item.with, context)
      const nested = composite(item.uses.slice('$/actions/'.length), cwd, nestedInputs, {
        ...env,
        ...environment,
        ...resolveFields(item.env, context),
        RUNNER_TEMP: temporary,
      }, external)
      logs += nested.logs
      status = nested.status
      Object.assign(environment, nested.environment)
      Object.assign(fields, nested.outputs)
    }
    else if (item.uses) {
      if (item.uses.startsWith('actions/upload-artifact@'))
        fields['artifact-id'] = '123'
      Object.assign(fields, external(item.uses, resolveFields(item.with, context)))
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
      status = result.status
      // A fixture can deliberately break GITHUB_OUTPUT to exercise write failures.
      if (status !== 0 && !statSync(outputPath, { throwIfNoEntry: false })?.isFile())
        continue
      for (const line of readFileSync(outputPath, 'utf8').trimEnd().split('\n').filter(Boolean)) {
        const equals = line.indexOf('=')
        fields[line.slice(0, equals)] = line.slice(equals + 1)
      }
      for (const line of readFileSync(environmentPath, 'utf8').trim().split('\n').filter(Boolean)) {
        const equals = line.indexOf('=')
        environment[line.slice(0, equals)] = line.slice(equals + 1)
      }
    }
  }
  const outputs = Object.entries(definition.outputs || {}).map(([key, value]) => [
    key,
    interpolate(value.value, context),
  ])
  return {
    status,
    logs,
    environment,
    outputs: Object.fromEntries(outputs.filter(([, value]) => status === 0 || value !== '')),
  }
}
