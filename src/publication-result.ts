import type { candidate } from './npm.ts'
import { createHash } from 'node:crypto'
import { appendFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'semver'
import { required } from './env.ts'

function cell(value: unknown) {
  return `<code>${String(value ?? 'unavailable').replace(/[&<>|`\r\n]/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '|': '&#124;',
    '`': '&#96;',
    '\r': '&#13;',
    '\n': '&#10;',
  } as Record<string, string>)[character])}</code>`
}

// Called only after release-it's npm publisher has succeeded. Never infer deployment.
export function publicationResult(env: NodeJS.ProcessEnv, checked: ReturnType<typeof candidate>, packageName: string, tarballSha256: string) {
  const version = parse(checked.version)?.version
  if (!version)
    throw new Error('Invalid published candidate version.')
  const identity = createHash('sha256').update(`${packageName}@${version}`).digest('hex').slice(0, 16)
  const artifactName = `npm-publication-${packageName.replace(/[^\w.-]/g, '-').slice(0, 64)}-${identity}`
  const result = {
    schemaVersion: 1,
    status: 'published',
    repository: env.GITHUB_REPOSITORY,
    packageName,
    version,
    sourceVersion: checked.version,
    npmTag: checked['dist-tag'],
    releaseTag: env.RELEASE_TAG,
    sourceSha: checked['source-sha'],
    tarballSha256,
    runId: env.GITHUB_RUN_ID || null,
    runAttempt: env.GITHUB_RUN_ATTEMPT || null,
    runUrl: env.GITHUB_RUN_ID
      ? `https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${encodeURIComponent(env.GITHUB_RUN_ID)}`
      : null,
  }
  const path = join(dirname(required(env, 'TARBALL')), 'publication-result.json')
  writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`)
  if (env.GITHUB_STEP_SUMMARY) {
    const rows = [
      ['Repository', result.repository],
      ['Package', packageName],
      ['npm version', version],
      ['Source version', checked.version],
      ['npm dist-tag', result.npmTag],
      ['Release tag', result.releaseTag],
      ['Source SHA', result.sourceSha],
      ['Tarball SHA-256', tarballSha256],
      ['Workflow run', result.runUrl],
      ['Run attempt', result.runAttempt],
      ['Publication artifact', artifactName],
    ]
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `## npm publication succeeded\n\n`
      + `| Field | Value |\n| --- | --- |\n${rows.map(([key, value]) => `| ${key} | ${cell(value)} |`).join('\n')
      }\n\nThis records npm publication only. Do not republish to repair an announcement or deployment.\n`)
    }
    catch {
      // The receipt is already saved. A presentation failure must not prevent its upload.
      console.warn('::warning::npm publication succeeded, but writing its summary failed. The JSON result is still saved for artifact upload.')
    }
  }
  return {
    'source-sha': result.sourceSha,
    version,
    'tarball-sha256': tarballSha256,
    'receipt-artifact-name': artifactName,
    'publication-result-path': path,
  }
}
