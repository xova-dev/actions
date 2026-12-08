<h1 align="center">
  <img src="docs/public/xova-actions-wordmark.svg" width="328" alt="Xova Actions">
</h1>

<p align="center">用一份 <code>.github/xova.json</code> 配置 GitHub Actions 的检查、构建、发布和部署。</p>

<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>
<p align="center">
  <a href="https://actions.xovajs.com/zh-cn/start/adoption">快速开始</a> ·
  <a href="https://actions.xovajs.com/zh-cn/start/project-workflows">工作流总览</a> ·
  <a href="#示例">示例</a>
</p>

<p align="center">
  <a href="https://actions.xovajs.com/zh-cn/start/project-workflows"><img src="https://actions.xovajs.com/diagrams/workflows-zh-cn.svg" width="840" alt="CI 可检查代码、构建下载产物或从指定分支部署。标签可只构建供下载的产物，也可发布版本或部署稳定版站点。"></a>
</p>

## 示例

在 `.github/workflows/` 中设置触发条件和权限。日常检查和构建调用 `ci.yml`，推送标签时调用 `tag.yml`。两个入口都从 `.github/xova.json` 读取项目命令。

复制示例时，将 `XOVA_ACTIONS_SHA` 替换为 `xova-dev/actions` 中已通过 CI 的完整提交 SHA。

| 示例项目 | 日常 CI | 标签发布 |
| --- | --- | --- |
| [downloads](examples/downloads) | 检查代码，构建可下载的源码 ZIP 和校验和，支持每夜运行。 | 从版本标签构建附件并创建 GitHub Release。 |
| [monorepo](examples/monorepo) | 检查共享包和文档站，构建网站产物，可选从 main 部署。 | 验证并发布 widget 的 npm 包、创建 GitHub Release，可选随稳定版部署网站。 |

自定义流程先运行 `prepare.yml`，再将同一个 `ctx` 传给所需阶段，可组合 `check.yml`、`artifact.yml`、`verify.yml`、`publish.yml` 和 `deploy.yml` 五个[基础工作流](.github/workflows)。字段与默认值见[项目配置](https://actions.xovajs.com/zh-cn/reference/project-config)，调用参数与权限见[工作流接口](https://actions.xovajs.com/zh-cn/reference/workflows)。准备发版或恢复失败任务时，见[发布指南](https://actions.xovajs.com/zh-cn/guides/releasing)和 [xova-release Skill](skills/xova-release/SKILL.md)。

## 本地开发

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm docs:dev
```

运行 `mise exec -- pnpm check` 验证工具库。本站的构建、预览和首次部署见[维护 Xova Actions](https://actions.xovajs.com/zh-cn/maintenance/verification)。
