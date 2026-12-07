import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

// Only the remote release API is replaced. The tag, changelog, files and digests are real.
interface ReleaseState {
  assets: { name: string, state: string, id?: number, digest?: string, size?: number }[]
  release: { id: number, tag_name: string, draft: boolean, body: string, prerelease: boolean, target_commitish?: string, make_latest?: string } | null
  writes: string[][]
  sha?: string
  lookup?: number
  failUpload?: string | null
}
export function remoteRelease(env: NodeJS.ProcessEnv) {
  const state: ReleaseState = {
    assets: [],
    release: null,
    writes: [],
    sha: env.EXPECTED_SHA,
  }
  const request: typeof fetch = async (url, options) => {
    assert.ok(typeof url === 'string' && options?.method)
    const { origin, pathname, searchParams } = new URL(url)
    const route = decodeURIComponent(pathname).slice((`/repos/${env.GITHUB_REPOSITORY}/`).length)
    const method = options.method
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer fixture-only')
    assert.equal(origin, route.endsWith('/assets') && method === 'POST'
      ? 'https://uploads.github.com'
      : 'https://api.github.com')
    if (method !== 'GET')
      state.writes.push([method, route])
    if (route === `commits/${env.GITHUB_REF}`)
      return Response.json({ sha: state.sha })
    if (route === `releases/tags/${env.RELEASE_TAG}`) {
      return state.release && !state.release.draft
        ? Response.json(state.release)
        : new Response(null, { status: state.lookup || 404 })
    }
    if (route === 'releases' && method === 'GET') {
      return Response.json(state.release
        ? [state.release]
        : [])
    }
    if (route === 'releases' && method === 'POST') {
      assert.equal(state.release, null)
      state.release = {
        id: 42,
        ...JSON.parse(String(options.body)),
      }
      assert.equal(state.release?.draft, true)
    }
    else if (route === 'releases/42/assets' && method === 'GET') {
      return Response.json(state.assets)
    }
    else if (route === 'releases/42/assets' && method === 'POST') {
      const name = searchParams.get('name')
      assert.ok(name)
      if (name === state.failUpload) {
        state.assets.push({
          id: 88,
          name,
          state: 'starter',
          size: 0,
        })
        return new Response(null, { status: 502 })
      }
      assert.ok(options.body instanceof Blob)
      const digest = `sha256:${createHash('sha256').update(Buffer.from(await options.body.arrayBuffer())).digest('hex')}`
      const asset = { name, digest, state: 'uploaded' }
      state.assets.push(asset)
      return Response.json(asset)
    }
    else if (route === 'releases/assets/88' && method === 'DELETE') {
      state.assets = state.assets.filter(asset => asset.id !== 88)
      return new Response(null, { status: 204 })
    }
    else if (route === 'releases/42' && method === 'PATCH') {
      assert.ok(state.release)
      Object.assign(state.release, JSON.parse(String(options.body)))
    }
    else {
      assert.equal(`${method} ${route}`, 'GET releases/42')
    }
    return Response.json(state.release)
  }
  return { state, request }
}
