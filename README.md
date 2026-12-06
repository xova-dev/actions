# Xova Actions

English · [简体中文](README.zh-CN.md)

Xova Actions provides reusable GitHub Actions workflows for CI, npm publishing, GitHub Releases and documentation sites. Put your check and build commands in `.github/xova.json` and set triggers and permissions in `.github/workflows/`.

Call `ci.yml` for everyday checks and builds and `tag.yml` for tagged releases. Both read `.github/xova.json`. Custom pipelines can compose `check.yml`, `check-ci.yml`, `publish.yml` and `deploy.yml` directly. See the [reusable workflows](.github/workflows).

When copying an example, replace `XOVA_ACTIONS_SHA` with the full SHA of a commit that passed CI in `xova-dev/actions`. To get started, [add a read-only check to a pull request](https://actions.xovajs.com/en/start/adoption).

| Example project | Daily CI | Tag publication |
| --- | --- | --- |
| [downloads](examples/downloads) | Check code and build a downloadable source ZIP and checksum, including on nightly runs. | Build the tagged assets and attach them to a GitHub Release. |
| [monorepo](examples/monorepo) | Check the workspace, build the site and optionally deploy from main. | Verify and publish the widget tarball to npm, create a GitHub Release and optionally deploy the stable site. |

Use the [workflow diagram](https://actions.xovajs.com/en/start/project-workflows) to choose your jobs. Look up fields and defaults in the [project configuration](https://actions.xovajs.com/en/reference/project-config). The [interface reference](https://actions.xovajs.com/en/reference/workflows) lists their inputs and permissions. For release preparation and failed jobs, see the [release guide](https://actions.xovajs.com/en/guides/releasing) and the [xova-release Skill](skills/xova-release/SKILL.md).

## Local development

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm docs:dev
```

Run `mise exec -- pnpm check` to verify the toolkit. To build, preview or deploy this documentation site, see [Maintain Xova Actions](https://actions.xovajs.com/en/maintenance/verification).
