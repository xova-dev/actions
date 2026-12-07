import { appendFileSync, mkdirSync } from 'node:fs'
import process from 'node:process'
import { required } from './env.ts'

type Outputs = Record<string, string | boolean | undefined>
type Command = (env: NodeJS.ProcessEnv) => Outputs | Promise<Outputs>
const commands = {
  'source': async () => (await import('./git.ts')).source,
  'select-deployment-build': async () => (await import('./artifact-selection.ts')).selectDeploymentBuild,
  'checked-ci': async () => (await import('./checked-ci.ts')).checkedCI,
  'check-deployment-eligibility': async () => (await import('./check-release-eligibility.ts')).checkDeploymentEligibility,
  'check-release-notes': async () => (await import('./github-release.ts')).checkReleaseNotes,
  'github-release': async () => (await import('./github-release.ts')).githubRelease,
  'npm-candidate': async () => (await import('./npm.ts')).candidate,
  'artifact-pack': async () => (await import('./artifact.ts')).packArtifact,
  'artifact-download-directory': async () => (await import('./artifact.ts')).downloadDirectory,
  'artifact-validate': async () => (await import('./artifact.ts')).validate,
  'worker-prepare': async () => (await import('./artifact.ts')).prepareWorker,
  'worker-preview-url': async () => (await import('./artifact.ts')).previewUrl,
} satisfies Record<string, () => Promise<Command>>

const name = process.env.INPUT_COMMAND ?? ''
async function main() {
  if (!Object.hasOwn(commands, name))
    throw new Error('Unknown toolkit command.')
  const command = await commands[name as keyof typeof commands]()
  if (process.env.RUNNER_TEMP)
    mkdirSync(process.env.RUNNER_TEMP, { recursive: true })
  process.chdir(required(process.env, 'INPUT_WORKING-DIRECTORY'))
  const outputs = await command(process.env)
  for (const [key, value] of Object.entries(outputs)) {
    if (/[\r\n]/.test(String(value)))
      throw new Error('Action outputs cannot contain newlines.')
    appendFileSync(required(process.env, 'GITHUB_OUTPUT'), `${key}=${value}\n`)
  }
}

main().catch((error: unknown) => {
  if (name === 'checked-ci' && (error as NodeJS.ErrnoException)?.code === 'INVALID_CI_INPUT')
    appendFileSync(required(process.env, 'GITHUB_OUTPUT'), 'input-error=true\n')
  console.error(error instanceof Error
    ? error.message
    : String(error))
  process.exitCode = 1
})
