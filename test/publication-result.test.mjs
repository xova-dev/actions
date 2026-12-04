import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { publicationResult } from '../lib/publication-result.mjs'
import { fixture, workflow } from './helpers.mjs'

test('publication evidence escapes summary fields and uses distinct safe artifact names for scoped packages', t => {
  const project = fixture(t)
  const env = {
    TARBALL: join(project.cwd, 'package.tgz'), GITHUB_STEP_SUMMARY: join(project.cwd, 'summary'),
    GITHUB_REPOSITORY: 'fixture/project', RELEASE_TAG: 'prefix|<script>`v0.1.0',
    NPM_TOKEN: 'not-part-of-the-result',
  }
  const checked = { version: '0.1.0', 'source-sha': project.git('rev-parse', 'HEAD'), 'dist-tag': 'latest' }
  const scoped = publicationResult(env, checked, '@scope-a/name', 'a'.repeat(64))
  const receipt = readFileSync(scoped['publication-result-path'], 'utf8')
  const summary = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8')
  assert.match(summary, /prefix&#124;&lt;script&gt;&#96;v0.1.0/)
  assert.doesNotMatch(summary, /<script>|not-part-of-the-result/)
  assert.doesNotMatch(receipt, /not-part-of-the-result|TARBALL|NPM_TOKEN/)
  assert.equal(JSON.parse(receipt).runUrl, null)
  const other = publicationResult(env, checked, '@scope/a-name', 'a'.repeat(64))
  assert.notEqual(scoped['receipt-artifact-name'], other['receipt-artifact-name'])
  for (const result of [scoped, other]) assert.match(result['receipt-artifact-name'], /^[a-zA-Z0-9._-]+$/)
})

test('the release workflow exposes the saved result', () => {
  const definition = workflow('publish')
  for (const key of ['tarball-sha256', 'receipt-artifact-name']) {
    assert.equal(definition.on.workflow_call.outputs[key].value, '$' + '{{ jobs.npm.outputs.' + key + ' }}')
    assert.equal(definition.jobs.npm.outputs[key], '$' + '{{ steps.publish.outputs.' + key + ' }}')
  }
})

test('publish returns the npm SHA even if the GitHub Release fails, and falls back for standalone releases', () => {
  const value = workflow('publish').on.workflow_call.outputs['source-sha'].value
  const expression = value.slice(3, -2).replaceAll('.github-release', "['github-release']").replaceAll('.source-sha', "['source-sha']")
  const evaluate = Function('jobs', 'return (' + expression + ')')
  const npmSha = 'a'.repeat(40)
  const releaseSha = 'b'.repeat(40)
  for (const [npm, release, expected] of [[npmSha, '', npmSha], [npmSha, releaseSha, npmSha], ['', releaseSha, releaseSha], ['', '', '']])
    assert.equal(evaluate({ npm: { outputs: { 'source-sha': npm } }, 'github-release': { outputs: { 'source-sha': release } } }), expected)
})
