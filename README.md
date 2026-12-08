<h1 align="center">
  <img src="docs/public/xova-actions-wordmark.svg" width="328" alt="Xova Actions">
</h1>

<p align="center">Configure checks, builds, releases and deployments on GitHub Actions with one <code>.github/xova.json</code> file.</p>

<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>
<p align="center">
  <a href="https://actions.xovajs.com/en/start/adoption">Quick start</a> ·
  <a href="https://actions.xovajs.com/en/start/project-workflows">Workflow overview</a> ·
  <a href="#examples">Examples</a>
</p>

<p align="center">
  <a href="https://actions.xovajs.com/en/start/project-workflows"><img src="https://actions.xovajs.com/diagrams/workflows-en.svg" width="840" alt="CI can check code, build downloads or deploy from a branch. Tags can build downloads, publish releases or deploy a stable site."></a>
</p>

## Examples

Set triggers and permissions in `.github/workflows/`. Call `ci.yml` for everyday checks and builds, and `tag.yml` on tag pushes. Both read the project commands from `.github/xova.json`.

When copying an example, replace `XOVA_ACTIONS_SHA` with the full SHA of a commit that passed CI in `xova-dev/actions`.

| Example project | Daily CI | Tag publication |
| --- | --- | --- |
| [downloads](examples/downloads) | Check code and build a downloadable source ZIP and checksum, including on nightly runs. | Build the tagged assets and attach them to a GitHub Release. |
| [monorepo](examples/monorepo) | Check the workspace, build the site and optionally deploy from main. | Verify and publish the widget tarball to npm, create a GitHub Release and optionally deploy the stable site. |

Custom pipelines start with `prepare.yml` and pass its `ctx` to the [reusable workflows](.github/workflows) `check.yml`, `artifact.yml`, `verify.yml`, `publish.yml` and `deploy.yml`. Look up fields and defaults in the [project configuration](https://actions.xovajs.com/en/reference/project-config). The [interface reference](https://actions.xovajs.com/en/reference/workflows) lists workflow inputs and permissions. For release preparation and failed jobs, see the [release guide](https://actions.xovajs.com/en/guides/releasing) and the [xova-release Skill](skills/xova-release/SKILL.md).

## Local development

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm docs:dev
```

Run `mise exec -- pnpm check` to verify the toolkit. To build, preview or deploy this documentation site, see [Maintain Xova Actions](https://actions.xovajs.com/en/maintenance/verification).
