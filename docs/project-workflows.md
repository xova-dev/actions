# Project workflows

English | [简体中文](project-workflows.zh-CN.md)

Declare commands once in `.github/xova.json`. Shared workflows own setup, source checks, packing, artifact validation and deployment ordering. Consumers retain event triggers, product matrices, permissions and environments.

| Path | Shared entry | Side effects |
| --- | --- | --- |
| Code checks | `check.yml`, kind=code | Install and check source; no publication/deployment. |
| Documentation checks | `check.yml`, kind=docs | Check, build and upload a source-bound site; no deployment. |
| CI reuse before release | `ci-lookup.yml` | Reuse complete CI for the native SHA. Set `run-check-on-miss: true` to run the full `check.yml` on a miss. |
| Package release | `release.yml`, config-file | Validate tag/SHA/changelog, build docs, publish npm and announce on GitHub. A separate deployment caller can consume `release-docs`. |
| Independent documentation delivery | `docs-deploy.yml`, config-file | Validate and deploy the already checked site from the same run; no npm path. |
| Manual Workers preview | `docs-preview.yml`, source-sha | Check and build once or reuse a named same-run artifact. Return the preview deployment URL. |

These are separate permission boundaries: PR checks need contents:read only. All standard workflows use config-file (default .github/xova.json). Empty selections and missing files fail. Commands/setup/deployment come from that file without workflow-input overrides or fallback. Custom jobs/runners compose the operation actions directly. Runtime release tag, expected SHA, artifact name and retention remain explicit inputs.

```json
{
  "schemaVersion": 1,
  "setup": {
    "toolchain": "mise",
    "install-command": "pnpm install --frozen-lockfile"
  },
  "code": {
    "check-command": "pnpm check"
  },
  "npm": {
    "package-manager": "pnpm",
    "verify-command": "pnpm build",
    "package-verify-command": "pnpm test:pack"
  },
  "docs": {
    "provider": "github-pages",
    "check-command": "pnpm docs:typecheck",
    "build-command": "pnpm docs:build",
    "site-directory": "docs/.vitepress/dist",
    "environment-name": "github-pages",
    "concurrency-group": "github-pages",
    "deployment-policy": "latest-stable"
  }
}
```

The editable [Valibot definition](../config/project.mjs) owns settings, defaults and task requirements. pnpm build uses the official @valibot/to-json-schema converter to generate the [input JSON Schema](../config/project.schema.json) and esbuild to bundle the runtime parser; CI checks both generated outputs. Consumers install no toolkit dependencies. Unknown fields, types and selections fail before commands. Consumer configuration must be tracked inside the exact clean checkout and is never imported as executable code.

setup defaults to Node 24, npm ci and repository root. Documentation inherits its working directory/install command unless overridden. A docs-only project can omit code/npm; an npm-only project can omit docs. No product name has special behavior.

### Dependency caches

When cache settings are omitted, `check.yml` inspects the code or docs installation directory after toolchain setup. It selects npm for `npm-shrinkwrap.json` or `package-lock.json` (in that order), or pnpm for `pnpm-lock.yaml` if `pnpm` is on `PATH`. If both managers have lockfiles, or neither does, the check skips dependency caching. Detection only examines that directory.

Set `setup.cache` to select caches explicitly. Keys `npm`, `pnpm` and `uv` accept lockfile paths or globs relative to the checkout root. For example, `{"pnpm":"pnpm-lock.yaml","npm":"pnpm-lock.yaml","uv":"tests/skills/uv.lock"}` enables three download caches. Docs inherit `setup.cache` unless `docs.cache` replaces the entire mapping. An explicit `{}` disables dependency caching. The npm publish job uses only explicit `setup.cache` entries.

Setup restores the selected toolchain first. Setup runs `npm config get cache` and `pnpm store path --silent` in the installation directory for each enabled cache. `actions/cache` uses the resulting directory and the selected lockfile hash. Detected lockfile names are literal paths, while explicitly configured lockfile patterns support globs. The uv cache key includes OS, architecture, toolchain files and the uv lock hash. A selected uv pattern must match a file. No second uv installation is introduced. npm caching also exports `NPM_CONFIG_CACHE` for consumer subprocesses that explicitly accept it. Custom isolated consumers must honor that selection or retain their own cache.

When a code or docs check caches pnpm, it also restores `lockfile-verified.jsonl` from an exact match on OS, architecture and the selected lockfile hash. On a miss, the check saves this single file immediately after a successful install, before running project checks. Following `pnpm/setup`, it requires all prior records to remain intact and allows at most one new record per install command. If pnpm cannot report its metadata directory via `pnpm cache path`, the check uses the store cache alone. This applies automatically to both detected and explicitly configured pnpm caches.

Cache hits and misses both run the locked installation and all selected checks. Source, node_modules, Python virtual environments, build outputs, test results and publication credentials are not part of these dependency caches. Final-source and same-tarball checks are unchanged. uv caching is optional; measure restore/upload time against downloading wheels before enabling it for other projects.

### Task requirements

Required settings follow the selected task:

| Task | Required settings beyond the structural Schema |
| --- | --- |
| code | code.check-command. |
| docs | docs.check-command, docs.build-command and docs.site-directory, including provider=none. |
| release | npm.verify-command; the three docs build settings above only when docs.provider is not none. |
| deploy | `github-pages`, `cloudflare-workers` or `cloudflare-pages`. Workers reads `docs.wrangler-config` relative to `docs.working-directory` (default file `wrangler.jsonc`). Cloudflare Pages requires `docs.pages-project-name`. |

Unused sections may omit their task-specific commands. Unknown fields, invalid types and explicitly invalid values still fail in every section; defaults and docs inheritance are unchanged. The generated JSON Schema describes structural rules, while the parser enforces this task table because task is a workflow input.

Each check job reads and normalizes project JSON once at its initial exact-source gate. After installation, code uses check-source before its command; docs-build retains its own source guards around checks/builds. The final check-source step checks tracked files, index and HEAD again after either path before exporting successful outputs, without rereading JSON. Other jobs validate their own checkout/configuration independently. Final package candidate and same-tarball checks remain separate and unchanged.

For independent documentation publication, call docs-deploy.yml after successful kind=docs checks, passing config-file, the checked `source-sha` as `expected-sha`, and `artifact-id` from the same build. Callers upgrading from the default `documentation` name must pass the build output. Matrix callers can specify one `artifact-name` per site. Only the delivery call receives provider write permissions. A site published from main explicitly selects docs.deployment-policy=always; release-coupled sites retain latest-stable and receive the tag through `release-docs`. The adapter validates the same-run artifact before deployment.

```yaml
jobs:
  code:
    permissions:
      contents: read
    uses: xova-dev/actions/.github/workflows/check.yml@PENDING_ACTIONS_SHA
  docs:
    permissions:
      contents: read
    uses: xova-dev/actions/.github/workflows/check.yml@PENDING_ACTIONS_SHA
    with:
      kind: docs
```

PENDING_ACTIONS_SHA is an explicit local draft marker. Before consumer delivery, replace it with the full SHA of the delivered toolkit revision with passing remote CI; an older SHA cannot provide this new interface. config-file defaults to .github/xova.json. Product matrices can consume source-sha/code-changed after successful code checks, and still own OS/Node profiles and browser/hardware acceptance.

Ordinary CI places `code` and `docs` in one workflow with no dependency between them, using the same native source SHA. Run docs for every selected CI event rather than maintaining a second path-filtered workflow. A code/docs-only optimization affects the code job alone; docs still checks, builds and uploads its artifact. Both jobs retain contents:read and receive no deployment credentials. The toolkit's own `check` and `verify` jobs additionally test the toolkit and validate both reusable outputs/artifacts; consumers need not copy those jobs.

Ordinary CI can opt into detect-changes and declare both code.docs-only-command and code.docs-only-paths (Node path.matchesGlob patterns). Pushes compare the event before SHA; PRs compare the merge base. Empty changes, missing/unavailable bases or absent optimization settings run full checks. Configuration changes always run full checks; manual CI without a base does too. Release callers keep detect-changes=false: neither commit titles nor parent CI exempt the final candidate. Outputs are gated by successful checks; tracked source/index/HEAD are rechecked after code commands.

Release must depend on the consumer's complete checks for that exact SHA. With that gate, npm.verify-command can generate/build the package without repeating lint/types/examples in a fresh job. Without that gate it must include all required checks. Packing disables lifecycle scripts; TARBALL tests the actual publication file, whose SHA-256 is rechecked. Cross-platform tests may still pack separate files; this is not a claim of one tarball promoted across every platform.

### Reuse complete CI for the same candidate

Consumers decide which product jobs a docs-only diff can skip. A reduced run is not a full check. Dependency and tool caches only speed up jobs; a cache hit never passes a test. For transient failures use GitHub's **Re-run failed jobs**, not a new run of the entire matrix.

[RSP](../examples/rsp/publish.yml) sets `run-check-on-miss: true` on [ci-lookup.yml](../.github/workflows/ci-lookup.yml). Its `release` job depends on `verify` and uses its `source-sha`. A successful `verify` returns the candidate SHA, whether it reused CI or ran the full code check with the same `config-file`. [Matrix](../examples/matrix/publish.yml) uses the default lookup-only mode. An empty output triggers its own product matrix.

- **Reuse:** Select the newest `push` or `workflow_dispatch` run of the trusted CI workflow in this repository for the exact candidate SHA. Skip source checks only if that run succeeded (including required product matrices) and its selected attempt has a successful full-code check for the same config file and SHA. A PR, parent commit or release commit title is not evidence.
- **Fall back:** If there is no qualifying run, the lookup fails, or waiting times out, run the consumer's complete checks on the candidate. When waiting is enabled and the first lookup finds nothing, wait up to 5 seconds and check once more. Discovery and pending CI share the `wait-seconds` budget; `0` disables both waits.
- **Block:** Invalid lookup inputs or an unexpectedly skipped lookup block publication. When fallback is required, publish only if it succeeds and returns the exact candidate SHA. Cancelling the publication workflow stops it.

Only source checks are reused. Publication still verifies the actual tarball and its source, and builds any docs artifact in the same run.

## Standard stages and runtime inputs

All entries accept config-file. check also accepts kind/source-sha/detect-changes; release accepts release-tag/expected-sha. Independent deployment requires expected-sha and a release-tag for latest-stable. Documentation artifact settings do not affect the npm publication receipt.

Tag-triggered releases use the native tag by default. For automatic deployment, pass the `release-docs` output of a successful release directly to the `release-docs` input of a sibling `docs-deploy.yml` job. It carries the checked source, artifact ID, tag and configuration. Prereleases and packages without a docs provider skip deployment before entering an environment. Omit the deploy job for package-only delivery. The release caller grants `id-token: write` for npm and `contents: write` for the announcement. The deployment caller grants GitHub Pages `contents: read`, `pages: write` and `id-token: write`, or Cloudflare `contents: read` and its provider secrets.

Configuration owns setup, commands, providers, environments and policies. Multiple sites select separate tracked configuration files with distinct artifact names and site IDs; see the [multi-site blueprint](../examples/multi-site/docs.yml). [Adoption](adoption.md) covers administrator setup, [releasing](releasing.md) covers operations, and [verification](verification.md) defines test limits.

When upgrading the toolkit pin, change `docs.provider` from `pages` to `github-pages` or from `cloudflare` to `cloudflare-workers` in the same commit.

### Cloudflare Pages Direct Upload

Select `cloudflare-pages` and set the existing Pages project name. For independent delivery from `main`, have the caller select that branch and set `deployment-policy` to `always`. Pass the same config file to `check.yml` and `docs-deploy.yml`. The deployment job needs `contents: read`, `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with Pages write access. Wrangler uploads the verified `site/` to the project’s production environment and records the source SHA. The adapter rejects a root `_worker.js` file or directory, which Pages treats as a server-side entry point. See the [Pages project configuration](../examples/docs-only/.github/xova-cloudflare-pages.json).

### Cloudflare Workers static assets

`docs.site-directory` selects the build output. Deployment verifies the same-run artifact's repository, commit and digest, then restores it under the configuration's relative `assets.directory` in a fresh directory, including dotfiles. Supply a standalone JSONC configuration with an assets subdirectory and no `main`, `build.command` or inherited configuration. The toolkit pins Wrangler and invokes the official Wrangler Action. Deployment needs no consumer install or build.

When upgrading, remove the consumer `docs-recover.yml` entry and `docs.deploy-command`. For multiple sites set `docs.wrangler-config` to the tracked file for each site.

### Manual Cloudflare Workers previews

Give each site a unique `docs.site-id`. The two sites in the [multi-site example](../examples/multi-site/docs.yml) use `handbook` and `api`. To reuse a build in the same manual run, set both `artifact-name` on `check.yml` and `artifact-name` on `docs-preview.yml` to `${{ format('docs-{0}', matrix.site) }}`. The `handbook` preview then reads `docs-handbook`, and the `api` preview reads `docs-api`. The preview name selector was previously called `checked-artifact`. With both artifact selectors omitted, preview builds once and downloads by the returned ID.

Sites can build in parallel. Deployments to the same preview Worker in the repository run one at a time with `queue: max`.

Adopt the [manual caller](../examples/rsp/docs-preview.yml) at your approved toolkit SHA. An operator enters a full commit SHA reachable from a branch or tag in the caller repository. [docs-preview.yml](../.github/workflows/docs-preview.yml) runs the docs check and build once. If the same manual workflow already ran `check.yml` for that SHA and `docs.site-id`, make the preview call depend on the successful docs job and pass its `artifact-id` output. Pin the build and preview calls to the same toolkit revision. A missing or mismatched artifact fails the run.

Set up a dedicated parent Worker with a workers.dev preview URL in a separate preview account. In the consumer's `docs-preview` GitHub environment, set `CLOUDFLARE_PREVIEW_ACCOUNT_ID` and `CLOUDFLARE_PREVIEW_API_TOKEN`. Verify in Cloudflare that the token can write Workers **only in the preview account** and has no grants on production accounts or zones. Once verified, set the **repository variable** `XOVA_DOCS_PREVIEW_WORKER` to the preview parent name. Leaving the variable unset disables the workflow, including the build. Only `workflow_dispatch` can enter this path.

The adapter restores the verified assets and generates a preview configuration containing the parent name, compatibility date and static serving options, including `assets.base_path`. It runs `wrangler preview` with the fixed Preview name `manual`, ignores Dashboard base configuration and tags the deployment with the selected commit. Production routes and bindings stay out of the generated file. The workflow returns the immutable site URL, including its configured base path, as `preview-url` and writes it alongside the full source SHA in the run summary.

When previewing a historical commit, use the full SHA in the Cloudflare deployment tag or the GitHub Actions run summary to identify the source. Cloudflare’s `workers/commit_sha` annotation can point to the commit that triggered the workflow.

## Deployment policy

The deployment job evaluates the policy after passing its environment gate and acquiring its concurrency lock:

| Policy | Release tag | When docs can deploy |
| --- | --- | --- |
| `latest-stable` (default) | Required | The tag identifies the latest published stable GitHub Release and resolves to `expected-sha`. An older stable release is skipped. |
| `always` | Supplied | The tag identifies a published stable GitHub Release and resolves to `expected-sha`. It need not be the latest. |
| `always` | Omitted | No Release lookup; deploy the artifact for `expected-sha` (for example, a docs-only deployment from `main`). |

For tagged deployments, drafts and prereleases are skipped without querying the latest release. A failed required lookup or a tag/SHA mismatch fails the job rather than skipping it.

## Upstream references

Reviewed Vue core [CI](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/ci.yml), [tests](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/test.yml) and [release](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/release.yml), plus Nuxt [CI](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/ci.yml), [docs](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/docs.yml) and [release](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/release.yml). Vue reuses product tests for tagged publication. Nuxt shares setup, filters paths and separates pack/publish through Uppt actions. We adopt explicit ownership and reusable stages, keep release-it for this scope, and do not copy commit-message skips or monorepo release-PR automation. [GitHub reuse guidance](https://docs.github.com/en/actions/concepts/workflows-and-actions/reusing-workflow-configurations) separates workflow/job policy from composite steps.
