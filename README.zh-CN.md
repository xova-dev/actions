# Xova Actions

[English](README.md) · 简体中文

Xova Actions 提供可复用的 GitHub Actions 工作流，用于运行 CI、发布 npm 包、创建 GitHub Release 和部署文档站。把项目的检查和构建命令写在 `.github/xova.json`，在 `.github/workflows/` 中设置触发条件和权限。

项目可以通过 `jobs.<id>.uses` 调用 [`.github/workflows/`](.github/workflows) 下的四个工作流：`check.yml`、`check-ci.yml`、`publish.yml` 和 `deploy.yml`。带 `internal-` 前缀的工作流只用于本仓库的 CI 和文档站。

复制示例时，将 `XOVA_ACTIONS_SHA` 替换为 `xova-dev/actions` 中已通过 CI 的完整提交 SHA。第一次使用，可以先[给 PR 加一个只读检查](https://actions.xovajs.com/zh-cn/guides/adoption)。

| 示例项目 | 日常 CI | 标签发布 |
| --- | --- | --- |
| [downloads](examples/downloads) | 检查代码，构建可下载的源码 ZIP 和校验和，支持每夜运行。 | 从版本标签构建附件并创建 GitHub Release。 |
| [monorepo](examples/monorepo) | 检查共享包和文档站，构建网站产物，可选从 main 部署。 | 验证并发布 widget 的 npm 包、创建 GitHub Release，可选随稳定版部署网站。 |

用[工作流架构图](https://actions.xovajs.com/zh-cn/guides/project-workflows)选择任务，配置字段和权限见[接口参考](https://actions.xovajs.com/zh-cn/guides/architecture)。准备发版或恢复失败任务时，见[发布指南](https://actions.xovajs.com/zh-cn/guides/releasing)和 [xova-release Skill](skills/xova-release/SKILL.md)。

## 本地开发

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm docs:dev
```

运行 `mise exec -- pnpm check` 验证工具库。本站的构建、预览和首次部署见[维护 Xova Actions](https://actions.xovajs.com/zh-cn/maintenance/verification)。
