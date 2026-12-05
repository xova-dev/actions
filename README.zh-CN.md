# Xova Actions

[English](README.md) · 简体中文

Xova Actions 提供可复用的 GitHub Actions 工作流，用于运行 CI、发布 npm 包、创建 GitHub Release 和部署文档站。把项目的检查和构建命令写在 `.github/xova.json`，在 `.github/workflows/` 中设置触发条件和权限。

第一次使用，可以先[给 PR 加一个只读检查](https://actions.xovajs.com/zh-cn/guides/adoption)。

| 任务 | 样例 |
| --- | --- |
| 发布 npm 包 | [单包](examples/npm-package/) · [子目录包](examples/subpackage/) |
| 发布 ZIP 和校验和 | [GitHub Release 附件](examples/release-assets/) |
| 部署文档站 | [单个站点](examples/docs-only/) · [多个站点](examples/multi-site/) |
| 在发布前运行产品检查 | [跨平台检查（Matrix）](examples/matrix/) · [复用完整 CI（RSP）](examples/rsp/) |

配置字段和工作流输入见[项目工作流](https://actions.xovajs.com/zh-cn/guides/project-workflows)。准备发版或恢复失败任务时，见[发布指南](https://actions.xovajs.com/zh-cn/guides/releasing)和 [xova-release Skill](skills/xova-release/SKILL.md)。

## 本地开发

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm docs:dev
```

运行 `mise exec -- pnpm check` 验证工具库。本站的构建、预览和首次部署见[维护 Xova Actions](https://actions.xovajs.com/zh-cn/maintenance/verification)。
