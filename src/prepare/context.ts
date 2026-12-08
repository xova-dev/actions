import type { InferInput } from 'valibot'
import type { projectSchema } from '../../config/project.ts'
import { readFileSync } from 'node:fs'
import { parseProjectConfig, workflowPlan } from '../../config/project.ts'
import { configPaths, git, source } from '../git.ts'

export function readConfiguration(env: NodeJS.ProcessEnv, file: string, task: string, reachable: boolean) {
  const sha = source(env)['source-sha']
  if (reachable && !git('for-each-ref', '--count=1', '--contains=HEAD', '--format=%(refname)', 'refs/remotes/origin/', 'refs/tags/'))
    throw new Error('The selected commit must be reachable from a branch or tag in this repository.')
  const paths = configPaths(file)
  const json: unknown = JSON.parse(readFileSync(file, 'utf8'))
  const config = parseProjectConfig(json, task)
  const input = json as InferInput<typeof projectSchema>
  return { sha, paths, config, input }
}

export function readProject(env: NodeJS.ProcessEnv, file: string, task: string, reachable: boolean) {
  const { sha, paths, config, input } = readConfiguration(env, file, task, reachable)
  const tasks = workflowPlan(input, config, task, env.GITHUB_REF, env.GITHUB_EVENT_NAME)
  const setup = {
    code: { ...config.setup, cache: config.checks?.cache },
    artifact: {
      ...config.setup,
      'install-command': config.artifact['install-command'],
      'working-directory': config.artifact['working-directory'],
      'cache': (input.artifact?.cache || input.setup?.cache) && config.artifact.cache,
    },
  }
  return {
    source: {
      repository: env.GITHUB_REPOSITORY,
      sha,
      file,
      event: env.GITHUB_EVENT_NAME,
      ref: env.GITHUB_REF,
    },
    paths,
    config,
    setup,
    tasks,
  }
}

export type Project = ReturnType<typeof readProject>
