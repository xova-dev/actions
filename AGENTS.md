# Xova Actions

This repository owns reusable GitHub workflows, release-it presets and the
`xova-release` Skill. Consumer repositories own their checks, release content and
deployment configuration. Organization defaults and workflow templates belong to
`xova-dev/.github`.

- Reuse release-it and the official Conventional Changelog plugin through
  config/.release-it.json; do not rebuild their version/changelog lifecycle.
- Use release-it's native CLI and npm publisher. Keep custom code limited to
  candidate, tarball and deployment invariants absent from upstream tools.
- The default release-it run owns version/changelog and Git delivery through tag push.
  CI publishes npm when configured, publishes the tagged changelog and verified
  Release assets, then deploys stable docs. Standalone GitHub Releases use the
  native tag and exact source without package metadata. Package tests
  consume TARBALL; publish the same bytes using the selected pnpm/npm packer.
- Use `mise exec -- pnpm install --frozen-lockfile` and `mise exec -- pnpm check`;
  check regenerates distribution files, then runs tests and lint.
- Show pnpm first in documentation when readers can choose a package manager.
  Match commands for a specific project or fixture to its lockfile.
- Keep the semver bundle and its license in Git; mark only generated code as
  linguist-generated. CI uses `mise exec -- pnpm build:check` without rewriting
  files or automatically committing/pushing. Consumers do not install toolkit
  dependencies. Keep final-candidate and same-tarball checks around native tools.
- Keep project configuration/defaults/task rules in config/project.ts with Valibot;
  generate input JSON Schema and bundle its parser alongside semver. Preserve both
  licenses and reject unsupported JSON Schema conversion. check.yml and artifact.yml run standalone checks and builds.
  CI shares their check and artifact-build actions. Only prepare creates ctx;
  stages return their own outputs. verify.yml owns full CI evidence and fallback. Standard workflows
  accept tracked project JSON and runtime selectors; custom jobs use composites.
  release and deployment remain separate permission graphs. Do not retain deprecated
  entries, input aliases or compatibility wrappers for this unreleased interface.
- Use `mise exec -- pnpm lint`. `lint:actions` runs actionlint 1.7.12 on
  workflows/examples and action-validator 0.9.0 on action metadata under actions/.
  ShellCheck checks workflow scripts through actionlint and Bash steps in
  composite actions directly.
  `lint:repo` runs Antfu ESLint on JS/TS, Markdown, YAML, JSON/JSONC, TOML and pnpm configuration.
- Test observable preparation and workflow behavior with temporary Git fixtures;
  never publish packages or deploy sites as a local test.
- Validate the final candidate commit. Release notes, migration documents and
  other necessary changes are allowed; do not require a version-only commit or
  substitute parent CI for candidate verification.
- Keep scripts deterministic and the Skill short. Project commands belong to the
  consumer; do not add Matrix- or RSP-specific branches to shared workflows.
- Standard release and deployment orchestration belongs here. Consumers
  keep thin event entries, product commands and their required product matrices;
  do not copy generic composite runners or upstream regression suites into them.
- Evaluate deployment policy inside the provider environment/concurrency gate.
  Scope deployment grants at a separate caller boundary. Deploy tagged docs only
  from published stable Releases. Use native job reruns, not publisher retry logic.
  If npm publication is uncertain, stop for manual verification.
- Preserve existing authorization. Implementation does not authorize committing,
  pushing, tagging, publication, deployment or installing the Skill globally.
