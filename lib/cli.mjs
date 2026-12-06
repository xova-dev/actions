import { appendFileSync, mkdirSync } from 'node:fs'
import process from 'node:process'

try {
  // Source/artifact guards must not load configuration or npm-only dependencies.
  const route = new Map([
    [
      'read-deployment-history',
      ['./branch-deployment.mjs', 'readDeploymentHistory'],
    ],
    [
      'check-deployment-eligibility',
      ['./check-release-eligibility.mjs', 'checkDeploymentEligibility'],
    ],
    [
      'project-config',
      ['./project.mjs', 'projectConfig'],
    ],
    [
      'npm-candidate',
      ['./npm.mjs', 'candidate'],
    ],
    [
      'source',
      ['./git.mjs', 'source'],
    ],
    [
      'artifact-pack',
      ['./artifact.mjs', 'packArtifact'],
    ],
    [
      'artifact-download-directory',
      ['./artifact.mjs', 'downloadDirectory'],
    ],
    [
      'artifact-validate',
      ['./artifact.mjs', 'validate'],
    ],
    [
      'worker-prepare',
      ['./artifact.mjs', 'prepareWorker'],
    ],
    [
      'worker-preview-url',
      ['./artifact.mjs', 'previewUrl'],
    ],
    [
      'check-release-eligibility',
      ['./check-release-eligibility.mjs', 'checkReleaseEligibility'],
    ],
    [
      'check-release-notes',
      ['./github-release.mjs', 'checkReleaseNotes'],
    ],
    [
      'github-release',
      ['./github-release.mjs', 'githubRelease'],
    ],
    [
      'checked-ci',
      ['./checked-ci.mjs', 'checkedCI'],
    ],
  ]).get(process.argv[2])
  if (!route)
    throw new Error('Unknown toolkit command.')
  const command = (await import(route[0]))[route[1]]
  if (process.env.RUNNER_TEMP)
    mkdirSync(process.env.RUNNER_TEMP, { recursive: true })
  const outputs = await command(process.env)
  for (const [key, value] of Object.entries(outputs)) {
    if (/[\r\n]/.test(String(value)))
      throw new Error('Action outputs cannot contain newlines.')
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
  }
}
catch (error) {
  // Preserve fatal input errors even when the optional lookup job fails.
  if (process.argv[2] === 'checked-ci' && error.code === 'INVALID_CI_INPUT')
    appendFileSync(process.env.GITHUB_OUTPUT, 'input-error=true\n')
  console.error(error.message)
  process.exitCode = 1
}
