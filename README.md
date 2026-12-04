# Xova Actions

English | [简体中文](README.zh-CN.md)

Composable GitHub Actions for GitHub Releases with downloadable assets, public npm publication, static sites and prebuilt Cloudflare Workers,
plus release-it presets and a short release Skill. Projects own their tools,
checks, release contents, environments and deployment policy. Organization defaults
and workflow templates stay in `xova-dev/.github`.

The stable interface has not been released. Every `@v1` example is a placeholder.
Use PENDING_ACTIONS_SHA for local consumer drafts that need uncommitted interfaces,
then pin the delivered toolkit's full SHA after its remote CI passes. Code/docs CI
does not establish npm OIDC, publication or deployment acceptance.

Start with [project workflows](docs/project-workflows.md): one declarative configuration for ordinary CI, manual documentation preview, independent component deployment and tag releases. Product matrices and event policy remain in consumers; setup and common checks stay here. Custom jobs compose [operation actions](docs/architecture.md#public-actions) directly.

Ordinary CI runs `code` and `artifact` in parallel. Checks detect [npm or pnpm dependency caches](docs/project-workflows.md#dependency-caches) from the lockfile in each install directory. Successful npm jobs save a [publication result](docs/publication-results.md).

## Choose an entry

| Entry | Responsibility |
| --- | --- |
| [actions/](actions/) | Composable steps; caller owns checkout, tools, dependencies and job policy. |
| [.github/workflows/](.github/workflows/) | Ubuntu recipes with Node/npm defaults and optional consumer mise setup. |
| [lib/](lib/) | Internal implementations; not a public CLI API. |
| [release-it preset](config/.release-it.json) | Update the version and changelog, commit, tag and push. Pushing the tag triggers CI publication. |
| [publication preset](config/npm-publish.mjs) | release-it's built-in npm publisher with candidate and tarball checks. |
| [xova-release](skills/xova-release/SKILL.md) | Agent guidance preserving project checks and authorization. |

Read the [architecture and interface contract](docs/architecture.md), then the
[adoption guide](docs/adoption.md).

## Independent consumers

- [npm-package](examples/npm-package/publish.yml): npm-only project using the publication recipe; no mise or pnpm.
- [subpackage](examples/subpackage/publish.yml): the shared `publish.yml` publishes `packages/widget` on `widget@*` tags. The [project config](examples/subpackage/.github/xova.json) sets the working directory and tag prefix.
- [docs-only](examples/docs-only/docs.yml): no package.json or npm release; deploys documentation from main.
- [release-assets](examples/release-assets/publish.yml) publishes a ZIP and checksum without an npm package.
- [multi-site](examples/multi-site/docs.yml): blueprint for two npm-workspace sites, separate artifacts, environments and Cloudflare targets. Supply workspaces and a tracked Wrangler configuration for each site.

The first four examples are runnable. Before publishing, replace the example package names and repository metadata as described in the [adoption guide](docs/adoption.md).

[Matrix](examples/matrix/publish.yml) and [RSP](examples/rsp/publish.yml) demonstrate
project policy: required CI, explicit mise/pnpm, publication before deployment,
and latest-stable eligibility checked inside the serialized deployment job.
Deployment adapters themselves require neither npm nor a GitHub Release.

## Release a version

Use the project's installed CLI with the [release-it preset and required versions](docs/release-it.md).

Preview the version and notes without delivering:

```sh
pnpm exec release-it 0.4.0 --ci --dry-run
```

Only when ready to release, omit `--dry-run`: release-it updates the version and
changelog, commits, tags and pushes. The tag push triggers CI to verify the
commit, publish npm, create the GitHub Release from the tagged changelog, then
deploy documentation for stable versions. See
[releasing](docs/releasing.md).

## Development

```sh
mise install
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check
```

`pnpm check` regenerates distribution files, then runs tests and lint. Review generated changes alongside their sources. See [verification](docs/verification.md) for what these checks cover.
