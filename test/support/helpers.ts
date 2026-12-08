import type { TestContext } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

export type Fixture = ReturnType<typeof fixture>
export type Fields = Record<string, string>
export type Inputs = Record<string, string | number | boolean | undefined>
export type HostedAction = (uses: string, inputs: Fields) => NodeJS.ProcessEnv | void
export interface Input { default?: string | number | boolean, required?: boolean, type?: string }
export interface Step {
  'id': string
  'name': string
  'run': string
  'uses': string
  'if': string
  'shell': string
  'env': Fields
  'with': Fields
  'continue-on-error'?: boolean
  'working-directory': string
}
export interface Job extends Step {
  'strategy': { matrix: { include: string } }
  'defaults'?: { run: { 'working-directory'?: string } }
  'steps': Step[]
  'needs': string | string[]
  'outputs': Fields
  'permissions': Fields
  'environment': string | { name: string, url?: string }
  'concurrency': Fields
  'secrets': Fields | string
  'continue-on-error'?: boolean
}
interface Call {
  inputs: Record<string, Input>
  outputs: Record<string, { value: string }>
  secrets: Record<string, { required?: boolean }>
}
export interface Workflow {
  on: { workflow_call: Call, workflow_dispatch: Call, push: { branches?: string[], tags?: string[] }, pull_request?: unknown }
  jobs: Record<string, Job>
  env: Fields
  permissions: Fields
  concurrency: Fields
}
export interface Action {
  inputs: Record<string, Input>
  runs: { using: string, main: string, steps: Step[] }
  outputs: Record<string, { value: string }>
}
export const root = fileURLToPath(new URL('../../', import.meta.url))
export const wranglerVersion = readFileSync(join(root, 'config/wrangler-version'), 'utf8').trim()
export const workflow = (name: string): Workflow => parse(readFileSync(join(root, '.github/workflows', `${name}.yml`), 'utf8'))
export const action = (name: string): Action => parse(readFileSync(join(root, 'actions', name, 'action.yml'), 'utf8'))
export const actionStep = (name: string, id: string) => action(name).runs.steps.find(item => item.id === id || item.name === id)!
// Run a single shipped CLI step with its action inputs and resolved fixture environment.
export function runCliStep(step: Step, cwd: string, env: NodeJS.ProcessEnv, toolkit = root) {
  if (step.uses !== '$/actions/cli')
    throw new Error(`Expected a CLI action step: ${step.id}`)
  return runStep('"$ACTION_NODE" "$ACTION_MAIN"', cwd, {
    ...env,
    'ACTION_NODE': process.execPath,
    'ACTION_MAIN': join(toolkit, 'actions/cli', action('cli').runs.main),
    'INPUT_COMMAND': step.with.command,
    'INPUT_WORKING-DIRECTORY': '.',
  })
}
export const exampleWorkflow = (example: string, name: string): Workflow => parse(readFileSync(join(root, 'examples', example, '.github/workflows', `${name}.yml`), 'utf8'))
export function copyExample(name: string, destination: string) {
  cpSync(join(root, 'examples', name), destination, {
    recursive: true,
    filter: path => !['node_modules', 'dist', '_site'].includes(basename(path)),
  })
}
export function fixture(t: TestContext, version = '0.1.0') {
  const cwd = mkdtempSync(join(tmpdir(), 'xova-actions-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (path: string, value: unknown) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), typeof value === 'string'
      ? value
      : JSON.stringify(value))
  }
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  const commit = (message: string) => {
    git('add', '.')
    git('-c', 'commit.gpgsign=false', 'commit', '-qm', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '--initial-branch=main')
  git('config', 'user.name', 'Release Fixture [bot]')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'tag.gpgSign', 'false')
  git('config', 'core.hooksPath', '/dev/null')
  write('package.json', {
    name: 'xova-release-fixture',
    version,
    repository: 'github:fixture/project',
    files: ['dist/'],
  })
  write('source.js', 'export const answer = 1\n')
  write('CHANGELOG.md', '# Changelog\n')
  commit('chore: initial')
  git('tag', `v${version}`)
  return { cwd, write, git, commit }
}

export function runStep(run: string, cwd: string, env: NodeJS.ProcessEnv = {}) {
  // Fixture publications must never write success summaries into the hosting CI job.
  return spawnSync('/bin/bash', ['-e', '-o', 'pipefail', '-c', run], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: {
      ...process.env,
      npm_config_registry: 'http://127.0.0.1:9',
      npm_config_userconfig: '/dev/null',
      // Workflow commands run independently of this process's Node test runner.
      NODE_TEST_CONTEXT: undefined,
      XOVA_ACTION_PATH: join(root, 'actions/publish-npm'),
      GITHUB_REPOSITORY: 'fixture/project',
      GITHUB_EVENT_NAME: undefined,
      GITHUB_REF: undefined,
      GITHUB_SHA: undefined,
      GITHUB_OUTPUT: join(cwd, 'step-output'),
      GITHUB_STEP_SUMMARY: join(cwd, 'step-summary'),
      RUNNER_TEMP: join(cwd, 'runner'),
      ...env,
    },
  })
}
export const output = (result: { stdout: string, stderr: string }) => result.stdout + result.stderr
export const step = (name: string, id: string) => Object.values(workflow(name).jobs).flatMap(job => job.steps || []).find(item => item.id === id)!

// Use the locked native CLI without network installation in temporary consumers.
export function linkReleaseIt(directory: string) {
  mkdirSync(join(directory, 'node_modules/.bin'), { recursive: true })
  symlinkSync(join(root, 'node_modules/release-it'), join(directory, 'node_modules/release-it'))
  symlinkSync('../release-it/bin/release-it.js', join(directory, 'node_modules/.bin/release-it'))
}

// Intercept only remote publication; execute all other npm commands normally.
export function stubNpmPublication(project: Fixture) {
  const npm = execFileSync('/usr/bin/which', ['npm'], { encoding: 'utf8' }).trim()
  project.write('bin/npm.cjs', `#!${process.execPath}\n${[
    'const fs=require(\'node:fs\'), cp=require(\'node:child_process\');',
    'if(process.argv[2]===\'publish\'){if(process.env.PUBLISH_FAILURE)process.exit(42);fs.writeFileSync(process.env.PUBLISH_RECORD,JSON.stringify({args:process.argv.slice(2),digest:require(\'node:crypto\').createHash(\'sha256\').update(fs.readFileSync(process.argv[3])).digest(\'hex\')}));}',
    'else {const r=cp.spawnSync(process.env.FIXTURE_NPM,process.argv.slice(2),{stdio:\'inherit\'});process.exit(r.status??1);}',
  ].join('\n')}`)
  chmodSync(join(project.cwd, 'bin/npm.cjs'), 0o755)
  symlinkSync('npm.cjs', join(project.cwd, 'bin/npm'))
  symlinkSync('/bin/bash', join(project.cwd, 'bin/bash'))
  return {
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    FIXTURE_NPM: npm,
    PUBLISH_RECORD: join(project.cwd, 'publication.json'),
  }
}
