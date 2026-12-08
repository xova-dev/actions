import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { isDeepStrictEqual } from 'node:util'
import { readConfiguration } from './context.ts'

try {
  const task = process.env.INPUT_TASK
  const ctx = JSON.parse(process.env.INPUT_CTX || '')
  if (task !== 'deploy' && task !== 'publish')
    throw new Error('Expected a publish or deploy boundary.')
  if (ctx.source.repository !== process.env.GITHUB_REPOSITORY || (task === 'publish' && (ctx.source.sha !== process.env.GITHUB_SHA || !ctx.plan.publish)))
    throw new Error('Delivery context does not match the selected repository or publication source.')
  const { config, sha } = readConfiguration({ ...process.env, EXPECTED_SHA: ctx.source.sha }, ctx.source.file, task, process.env['INPUT_REQUIRE-REACHABLE'] === 'true')
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(config)), ctx.config))
    throw new Error('Prepared configuration differs from the tracked project at the selected source.')
  appendFileSync(process.env.GITHUB_OUTPUT!, `config=${JSON.stringify(ctx.config)}\nsource-sha=${sha}\n`)
}
catch (error) {
  console.error(error instanceof Error
    ? error.message
    : String(error))
  process.exitCode = 1
}
