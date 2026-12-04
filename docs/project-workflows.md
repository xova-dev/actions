# Project workflows

English | [简体中文](project-workflows.zh-CN.md)

Declare commands once in `.github/xova.json`. Shared workflows own setup, source checks, packing, artifact validation and deployment ordering. Consumers retain event triggers, product matrices, permissions and environments.

| Path | Shared entry | Side effects |
| --- | --- | --- |
| Code checks | `check.yml`, task=code | Install and check source; no publication/deployment. |
| Component build | `check.yml`, task=artifact | Check, build and upload a source-bound static site or Worker bundle. |
| CI reuse before release | `check-ci.yml` | Reuse complete CI for the native SHA. Set `run-check-on-miss: true` to run the full `check.yml` on a miss. |
| Publication | `publish.yml` | Verify the tag and changelog, publish npm when configured, then publish the GitHub Release with its selected assets. |
| Production deployment | `deploy.yml`, target=production (default) | Deploy the selected artifact under the configured production policy. |
| Workers preview | `deploy.yml`, target=preview | Deploy an existing static Worker artifact and return its immutable `url`. |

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
    "tarball-verify-command": "pnpm test:pack"
  },
  "artifact": {
    "provider": "github-pages",
    "check-command": "pnpm docs:typecheck",
    "build-command": "pnpm docs:build",
    "output-directory": "docs/.vitepress/dist",
    "environment": "github-pages",
    "concurrency-group": "github-pages",
    "deployment-policy": "latest-stable"
  }
}
```

The editable [Valibot definition](../config/project.mjs) owns settings, defaults and task requirements. pnpm build uses the official @valibot/to-json-schema converter to generate the [input JSON Schema](../config/project.schema.json) and esbuild to bundle the runtime parser; CI checks both generated outputs. Consumers install no toolkit dependencies. Unknown fields, types and selections fail before commands. Consumer configuration must be tracked inside the exact clean checkout and is never imported as executable code.

setup defaults to Node 24, npm ci and repository root. Documentation inherits its working directory/install command unless overridden. A docs-only project can omit code/npm; an npm-only project can omit artifact. No product name has special behavior.

### GitHub Release assets

The [standalone example](../examples/release-assets/publish.yml) builds a ZIP and checksum from the verified commit. Set `"github-release": {}` to publish notes alone. The version comes from the tag (SemVer with a `v` prefix by default), and notes come from the tracked `CHANGELOG.md` under `setup.working-directory`. An npm project inherits `npm.tag-prefix`. A standalone project can set `github-release.tag-prefix` and needs no `package.json` or dependency installation.

For APKs and other downloads, build, sign and verify files in the consumer job. Upload their directory with `artifact-pack` using `kind: release-assets` and the default `component: app`. Pass its same-run ID to `publish.yml` as `release-artifact-id`. List the case-sensitive filenames from the payload root in `github-release.assets`. Omit the ID when there are no files to publish. The npm registry version, tarball digest and receipt outputs have values only after npm publication.

The publisher verifies the artifact repository, SHA and digest, creates a draft, uploads the selected files and checks their GitHub SHA-256 digests before publication. Rerun the failed GitHub Release job to resume a matching draft. An explicit asset list, including `[]`, must match the published assets exactly. When an npm project omits the list, reruns check the published tag, source, notes and prerelease status and leave consumer-owned attachments alone. The `source-sha` output prefers the npm publication SHA even if the subsequent GitHub Release fails. Standalone publications use the GitHub Release output. A custom job can call `publish-github-release` directly with `contents: write` and `GH_TOKEN`.

### Dependency caches

When cache settings are omitted, `check.yml` inspects the code or artifact installation directory after toolchain setup. It selects npm for `npm-shrinkwrap.json` or `package-lock.json` (in that order), or pnpm for `pnpm-lock.yaml` if `pnpm` is on `PATH`. If both managers have lockfiles, or neither does, the check skips dependency caching. Detection only examines that directory.

Set `setup.cache` to select caches explicitly. Keys `npm`, `pnpm` and `uv` accept lockfile paths or globs relative to the checkout root. For example, `{"pnpm":"pnpm-lock.yaml","npm":"pnpm-lock.yaml","uv":"tests/skills/uv.lock"}` enables three download caches. Docs inherit `setup.cache` unless `artifact.cache` replaces the entire mapping. An explicit `{}` disables dependency caching. The npm publish job uses only explicit `setup.cache` entries.

Setup restores the selected toolchain first. Setup runs `npm config get cache` and `pnpm store path --silent` in the installation directory for each enabled cache. `actions/cache` uses the resulting directory and the selected lockfile hash. Detected lockfile names are literal paths, while explicitly configured lockfile patterns support globs. The uv cache key includes OS, architecture, toolchain files and the uv lock hash. A selected uv pattern must match a file. No second uv installation is introduced. npm caching also exports `NPM_CONFIG_CACHE` for consumer subprocesses that explicitly accept it. Custom isolated consumers must honor that selection or retain their own cache.

When a code or artifact check caches pnpm, it also restores `lockfile-verified.jsonl` from an exact match on OS, architecture and the selected lockfile hash. On a miss, the check saves this single file immediately after a successful install, before running project checks. Following `pnpm/setup`, it requires all prior records to remain intact and allows at most one new record per install command. If pnpm cannot report its metadata directory via `pnpm cache path`, the check uses the store cache alone. This applies automatically to both detected and explicitly configured pnpm caches.

Cache hits and misses both run the locked installation and all selected checks. Source, node_modules, Python virtual environments, build outputs, test results and publication credentials are not part of these dependency caches. Final-source and same-tarball checks are unchanged. uv caching is optional; measure restore/upload time against downloading wheels before enabling it for other projects.

### Task requirements

Required settings follow the selected task:

| Task | Required settings beyond the structural Schema |
| --- | --- |
| code | code.check-command. |
| artifact | artifact.check-command, artifact.build-command and artifact.output-directory, including provider=none. |
| publish | Configure `github-release` or `npm`. npm requires `npm.verify-command`. Set `build-deploy-artifact: true` to require a successful component build before publication. |
| deploy | `artifact.provider` selects the platform. Cloudflare Pages requires `project-name`. Workers reads static config from source. Bundles require `worker-name` and supply their config inside the artifact. |

Unused sections may omit their task-specific commands. Unknown fields, invalid types and explicitly invalid values still fail in every section; defaults and docs inheritance are unchanged. The generated JSON Schema describes structural rules, while the parser enforces this task table because task is a workflow input.

Each check job reads and normalizes project JSON once at its initial exact-source gate. After installation, both paths run `check-source` before project commands. The artifact path runs the configured check and build, then `artifact-pack` verifies the source again when packaging the output. The final check-source step checks tracked files, index and HEAD again after either path before exporting successful outputs, without rereading JSON. Other jobs validate their own checkout/configuration independently. Final package candidate and same-tarball checks remain separate and unchanged.

Pass `source-sha` and `artifact-id` from the same successful build to `deploy.yml`. Matrix callers can select by a unique `artifact-name` instead. Only the deploy job needs provider write access. Independent production deployments from `main` select `artifact.deployment-policy: always`.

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
      task: artifact
```

PENDING_ACTIONS_SHA is an explicit local draft marker. Before consumer delivery, replace it with the full SHA of the delivered toolkit revision with passing remote CI; an older SHA cannot provide this new interface. config-file defaults to .github/xova.json. Product matrices can consume source-sha/full-code-check-required after successful code checks, and still own OS/Node profiles and browser/hardware acceptance.

Ordinary CI places `code` and `docs` in one workflow with no dependency between them, using the same native source SHA. Run docs for every selected CI event rather than maintaining a second path-filtered workflow. A code/docs-only optimization affects the code job alone; docs still checks, builds and uploads its artifact. Both jobs retain contents:read and receive no deployment credentials. The toolkit's own `check` and `verify` jobs additionally test the toolkit and validate both reusable outputs/artifacts; consumers need not copy those jobs.

Ordinary CI can opt into detect-changes and declare both code.docs-only-command and code.docs-only-paths (Node path.matchesGlob patterns). Pushes compare the event before SHA; PRs compare the merge base. Empty changes, missing/unavailable bases or absent optimization settings run full checks. Configuration changes always run full checks; manual CI without a base does too. Release callers keep detect-changes=false: neither commit titles nor parent CI exempt the final candidate. Outputs are gated by successful checks; tracked source/index/HEAD are rechecked after code commands.

Release must depend on the consumer's complete checks for that exact SHA. With that gate, npm.verify-command can generate/build the package without repeating lint/types/examples in a fresh job. Without that gate it must include all required checks. Packing disables lifecycle scripts; TARBALL tests the actual publication file, whose SHA-256 is rechecked. Cross-platform tests may still pack separate files; this is not a claim of one tarball promoted across every platform.

### Reuse complete CI for the same candidate

Consumers decide which product jobs a docs-only diff can skip. A reduced run is not a full check. Dependency and tool caches only speed up jobs; a cache hit never passes a test. For transient failures use GitHub's **Re-run failed jobs**, not a new run of the entire matrix.

[RSP](../examples/rsp/publish.yml) sets `run-check-on-miss: true` on [check-ci.yml](../.github/workflows/check-ci.yml). Its `release` job depends on `verify` and uses its `source-sha`. A successful `verify` returns the candidate SHA, whether it reused CI or ran the full code check with the same `config-file`. [Matrix](../examples/matrix/publish.yml) uses the default lookup-only mode. An empty output triggers its own product matrix.

- **Reuse:** Select the newest `push` or `workflow_dispatch` run of the trusted CI workflow in this repository for the exact candidate SHA. Skip source checks only if that run succeeded (including required product matrices) and its selected attempt has a successful full-code check for the same config file and SHA. A PR, parent commit or release commit title is not evidence.
- **Fall back:** If there is no qualifying run, the lookup fails, or waiting times out, run the consumer's complete checks on the candidate. When waiting is enabled and the first lookup finds nothing, wait up to 5 seconds and check once more. Discovery and pending CI share the `wait-seconds` budget; `0` disables both waits.
- **Block:** Invalid lookup inputs or an unexpectedly skipped lookup block publication. When fallback is required, publish only if it succeeds and returns the exact candidate SHA. Cancelling the publication workflow stops it.

Only source checks are reused. Publication still verifies the actual tarball and its source, and builds any docs artifact in the same run.

## Standard stages and runtime inputs

All entries accept `config-file`. `check.yml` selects a `task` and can require a reachable `source-sha` before executing project commands. `publish.yml` accepts `release-tag` and `expected-sha`. `deploy.yml` requires `source-sha` and exactly one of `artifact-id` or `artifact-name`. Production with `latest-stable` also requires `release-tag`.

After a successful release, call `deploy.yml` when `needs.release.outputs.deployable == 'true'`. Pass the release job’s `deploy-artifact-id` output to the `artifact-id` input. Supply the published `source-sha`, the release tag and the same `config-file` used for publication (both workflows default to `.github/xova.json`). The target environment evaluates deployment policy. For example, `latest-stable` skips a stable release if a newer stable release already exists. Prereleases and package-only releases return `deployable: 'false'`. With `provider: none`, a successful component build still returns `deploy-artifact-id` and `deployable` is `'false'`. Grant `id-token: write` and `contents: write` to the release caller. Give the deployment caller GitHub Pages permissions or the Cloudflare credentials for its provider.

Configuration owns setup, commands, providers, environments and policies. Multiple sites select separate tracked configuration files with distinct artifact names and component names; see the [multi-site blueprint](../examples/multi-site/docs.yml). [Adoption](adoption.md) covers administrator setup, [releasing](releasing.md) covers operations, and [verification](verification.md) defines test limits.

Upgrade the toolkit SHA, configuration and workflow calls together. Rename the `docs` section to `artifact`, `site-id` to `component` and `site-directory` to `output-directory`. Keep historical tags on their original toolkit SHA.

### Cloudflare Pages Direct Upload

Select `cloudflare-pages` and set the existing Pages project name. For independent delivery from `main`, have the caller select that branch and set `deployment-policy` to `always`. Pass the same config file to `check.yml` and `deploy.yml`. The deployment job needs `contents: read`, `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with Pages write access. Wrangler uploads the verified `payload/` to the project’s production environment and records the source SHA. The adapter rejects a root `_worker.js` file or directory, which Pages treats as a server-side entry point. See the [Pages project configuration](../examples/docs-only/.github/xova-cloudflare-pages.json).

### Cloudflare Workers static assets

`artifact.output-directory` selects the build output. Deployment verifies the same-run artifact's repository, commit and digest, then restores it under the configuration's relative `assets.directory` in a fresh directory, including dotfiles. Supply a standalone JSONC configuration with an assets subdirectory and no `main`, `build.command` or inherited configuration. The toolkit pins Wrangler and invokes the official Wrangler Action. Deployment needs no consumer install or build.

### Prebuilt Workers

Use this `artifact` section in the project JSON. `wrangler-config` is relative to `output-directory`. The bundle may keep sibling `server/` and `public/` directories. Select the paths and commands produced by your project.

```json
{
  "component": "api",
  "kind": "bundle",
  "provider": "cloudflare-workers",
  "worker-name": "example-api",
  "output-directory": ".output",
  "wrangler-config": "server/wrangler.json",
  "check-command": "npm test",
  "build-command": "npm run build"
}
```

The manifest records the final config path. Deployment verifies the expected component, kind, config path, Worker name and digest of the entire `payload/`. The pinned Wrangler runs `deploy --no-bundle` from a clean directory. Include `main`, its modules and any declared assets. Configure module collection in the final Wrangler config for split output. Bundles support production deployment. Preview accepts `static`.

### Manual Cloudflare Workers previews

Set a unique `artifact.component` for each site. The [multi-site example](../examples/multi-site/docs.yml) also sets the same component-specific `artifact-name` on the build and deploy calls. A single-component caller can pass the build’s `artifact-id` directly.

Sites can build in parallel. Deployments to the same preview Worker in the repository run one at a time with `queue: max`.

The [manual caller](../examples/rsp/docs-preview.yml) accepts one full SHA. It calls `check.yml` with `task: artifact` and `require-reachable: true`, then passes the checked SHA and artifact ID to [deploy.yml](../.github/workflows/deploy.yml) with `target: preview`. If the artifact already exists in the same run, call deploy with its selector directly. Pin both calls to the same toolkit revision.

Set up a dedicated parent Worker with a workers.dev preview URL in a separate preview account. In the consumer's `docs-preview` GitHub environment, set `CLOUDFLARE_PREVIEW_ACCOUNT_ID` and `CLOUDFLARE_PREVIEW_API_TOKEN`. Verify in Cloudflare that the token can write Workers **only in the preview account** and has no grants on production accounts or zones. Once verified, set the **repository variable** `XOVA_DOCS_PREVIEW_WORKER` to the preview parent name. With the variable unset, the manual example skips the build and its dependent preview. An explicit `deploy.yml` call with `target: preview` fails validation if the variable is missing or blank.

The adapter restores the verified assets and generates a preview configuration containing the parent name, compatibility date and static serving options, including `assets.base_path`. It runs `wrangler preview` with the fixed Preview name `manual`, ignores Dashboard base configuration and tags the deployment with the selected commit. Production routes and bindings stay out of the generated file. The workflow returns the immutable site URL, including its configured base path, as `url` and writes it alongside the full source SHA in the run summary.

### Previewing historical versions

Choose the interface from the tracked configuration at the **consumer commit**. Pin the caller to the matching full **toolkit SHA**.

- **Before migration (`docs`).** Dispatch the consumer's `docs-preview.yml` at a trusted branch or tag containing the old caller and its original pin. Supply the full historical `source-sha`. If the ref lacks that entry, use a trusted manual caller pinned to the compatible old `docs-preview.yml`, with the same input. The old workflow builds the selected source when no artifact selector is supplied.
- **After migration (`artifact`).** Dispatch the new manual caller with the historical `source-sha`. It checks that the commit is reachable from a consumer branch or tag, builds with the configuration at that SHA and passes the resulting ID to `deploy.yml` in the same run.

Use the full SHA in the Cloudflare deployment tag or GitHub Actions run summary to identify the preview source. Cloudflare’s `workers/commit_sha` annotation can point to the trigger commit. For production recovery, see [Failure recovery](releasing.md#failure-recovery).

## Deployment policy

The deployment job evaluates the policy after passing its environment gate and acquiring its concurrency lock:

| Policy | Release tag | When docs can deploy |
| --- | --- | --- |
| `latest-stable` (default) | Required | The tag identifies the latest published stable GitHub Release and resolves to `source-sha`. An older stable release is skipped. |
| `always` | Supplied | The tag identifies a published stable GitHub Release and resolves to `source-sha`. It need not be the latest. |
| `always` | Omitted | No Release lookup; deploy the artifact for `source-sha` (for example, a docs-only deployment from `main`). |

For tagged deployments, drafts and prereleases are skipped without querying the latest release. A failed required lookup or a tag/SHA mismatch fails the job rather than skipping it.

## Upstream references

Reviewed Vue core [CI](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/ci.yml), [tests](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/test.yml) and [release](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/release.yml), plus Nuxt [CI](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/ci.yml), [docs](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/docs.yml) and [release](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/release.yml). Vue reuses product tests for tagged publication. Nuxt shares setup, filters paths and separates pack/publish through Uppt actions. We adopt explicit ownership and reusable stages, keep release-it for this scope, and do not copy commit-message skips or monorepo release-PR automation. [GitHub reuse guidance](https://docs.github.com/en/actions/concepts/workflows-and-actions/reusing-workflow-configurations) separates workflow/job policy from composite steps.
