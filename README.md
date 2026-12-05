# Xova Actions

English · [简体中文](README.zh-CN.md)

Xova Actions provides reusable GitHub Actions workflows for CI, npm publishing, GitHub Releases and documentation sites. Put your check and build commands in `.github/xova.json` and set triggers and permissions in `.github/workflows/`.

To get started, [add a read-only check to a pull request](https://actions.xovajs.com/en/guides/adoption).

| Task | Examples |
| --- | --- |
| Publish to npm | [Single package](examples/npm-package/) · [Subdirectory package](examples/subpackage/) |
| Ship a ZIP and checksum | [GitHub Release assets](examples/release-assets/) |
| Deploy documentation | [Single site](examples/docs-only/) · [Multiple sites](examples/multi-site/) |
| Run product checks before publication | [Cross-platform checks (Matrix)](examples/matrix/) · [Reuse full CI (RSP)](examples/rsp/) |

See [project workflows](https://actions.xovajs.com/en/guides/project-workflows) for configuration and inputs. For release preparation and failed jobs, see the [release guide](https://actions.xovajs.com/en/guides/releasing) and the [xova-release Skill](skills/xova-release/SKILL.md).

## Local development

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm docs:dev
```

Run `mise exec -- pnpm check` to verify the toolkit. To build, preview or deploy this documentation site, see [Maintain Xova Actions](https://actions.xovajs.com/en/maintenance/verification).
