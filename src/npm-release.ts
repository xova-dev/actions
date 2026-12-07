import { appendFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { required } from './env.ts'
import { candidate, pack, verifyPackedCandidate } from './npm.ts'
import { publicationResult } from './publication-result.ts'

interface ReleaseItPlugin {
  config: { isDryRun: boolean, getContext: (key: string) => unknown }
  exec: (command: string[], options: { options: { external: boolean, cache: boolean, interactive: boolean } }) => Promise<unknown>
}

// Use the caller's locked release-it installation, as the native CLI does.
const require = createRequire(resolve('package.json'))
// eslint-disable-next-line antfu/no-top-level-await -- The plugin must extend the caller's release-it class.
const { Plugin }: { Plugin: new () => ReleaseItPlugin } = await import(pathToFileURL(require.resolve('release-it')).href)

const elapsed = (start: number) => `${((performance.now() - start) / 1000).toFixed(1)}s`

async function stage<T>(name: string, run: () => T | Promise<T>) {
  const start = performance.now()
  console.log(`${name}: starting`)
  try {
    const result = await run()
    console.log(`${name}: completed (${elapsed(start)})`)
    return result
  }
  catch (error) {
    console.error(`${name}: failed (${elapsed(start)})`)
    throw error
  }
}

export default class VerifiedPackage extends Plugin {
  declare checked: ReturnType<typeof candidate>
  declare packageName: string
  declare tarballSha256: string
  declare publishStart: number

  init() {
    this.checked = candidate(process.env)
    this.packageName = JSON.parse(readFileSync('package.json', 'utf8')).name
  }

  async beforeRelease() {
    if (this.config.isDryRun)
      return false
    const check = (command: string) => this.exec([
      'bash',
      '-e',
      '-o',
      'pipefail',
      '-c',
      command,
    ], {
      options: { external: true, cache: false, interactive: true },
    })
    await stage('Verify and build candidate', () => check(required(process.env, 'VERIFY_COMMAND')))
    const digest = await stage('Pack candidate', () => pack(process.env))
    const verifyTarball = process.env.TARBALL_VERIFY_COMMAND
    if (verifyTarball?.trim())
      await stage('Verify packed tarball', () => check(verifyTarball))
    await stage('Recheck source and tarball SHA-256', () => verifyPackedCandidate(process.env, digest))
    this.tarballSha256 = digest
    this.publishStart = performance.now()
    console.log(`Handing verified tarball to npm publisher: ${this.checked['source-sha']} sha256:${digest}`)
  }

  afterRelease() {
    if (this.config.isDryRun)
      return false
    // Git/GitHub/GitLab publishers are disabled by this preset; npm sets this only after publication.
    if (this.config.getContext('isReleased') !== true)
      throw new Error('The native npm publisher did not confirm publication; no successful result was generated.')
    console.log(`npm publication succeeded (${elapsed(this.publishStart)} since handoff)`)
    let result
    try {
      result = publicationResult(process.env, this.checked, this.packageName, this.tarballSha256)
    }
    catch (error) {
      throw new Error('npm publication succeeded, but saving its result failed. Do not republish; inspect this npm job and provenance.', { cause: error })
    }
    try {
      appendFileSync(required(process.env, 'GITHUB_OUTPUT'), Object.entries(result).map(([key, value]) => `${key}=${value}\n`).join(''))
    }
    catch (error) {
      throw new Error(`npm publication succeeded, but writing GITHUB_OUTPUT failed (${(error as NodeJS.ErrnoException).code}). Do not republish; inspect the npm job summary, logs and provenance.`, { cause: error })
    }
  }
}
