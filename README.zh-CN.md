# Xova Actions

[English](README.md) | 简体中文

用于带附件的 GitHub Release、公开 npm 包、静态站点及预构建 Cloudflare Worker 交付的可组合 GitHub Actions，附带 release-it 预设和简短的发布 Skill。项目拥有工具链、检查、发布材料、环境和部署策略；组织默认配置与模板仍归 `xova-dev/.github`。

当前尚未发布稳定接口，所有 `@v1` 都是占位引用。需要未提交接口的本地消费草稿使用 PENDING_ACTIONS_SHA；工具库交付且远端 CI 通过后，再固定到对应完整 SHA。代码和文档 CI 不代表 npm OIDC、发布或部署已经验收。

优先使用[项目工作流](docs/project-workflows.zh-CN.md)：一份声明式配置覆盖普通 CI、手动文档预览、独立组件部署和 tag 发布。产品矩阵和事件策略留在消费方，setup 和通用校验留在本仓库；自定义任务直接组合[操作 actions](docs/architecture.zh-CN.md#公共-actions)。

普通 CI 并行运行 `code` 和 `artifact`。检查任务根据各自安装目录中的锁文件自动选择 [npm 或 pnpm 依赖缓存](docs/project-workflows.zh-CN.md#依赖缓存)。npm 发布成功后保存[发布结果](docs/publication-results.zh-CN.md)。

## 选择入口

| 入口 | 职责 |
| --- | --- |
| [actions/](actions/) | 可组合步骤；调用方负责检出、工具、依赖与任务策略。 |
| [.github/workflows/](.github/workflows/) | Ubuntu 常用组合，默认 Node/npm，可显式选择消费项目的 mise。 |
| [lib/](lib/) | 内部实现，不是公共 CLI API。 |
| [release-it 预设](config/.release-it.json) | 更新版本和 changelog、提交、打标签并推送。推送标签会触发 CI 发布。 |
| [发布预设](config/npm-publish.mjs) | release-it 内置 npm 发布器，附带候选与 tarball 校验。 |
| [xova-release](skills/xova-release/SKILL.md) | 保留项目检查和授权边界的智能体指引。 |

先读[结构与接口契约](docs/architecture.zh-CN.md)，再读[接入指南](docs/adoption.zh-CN.md)。

## 独立消费样例

- [npm-package](examples/npm-package/publish.yml)：仅使用 npm，通过发布工作流接入，不需要 mise 或 pnpm。
- [subpackage](examples/subpackage/publish.yml)：推送 `widget@*` 标签时，共享工作流 `publish.yml` 发布 `packages/widget`；工作目录和标签前缀在[项目配置](examples/subpackage/.github/xova.json)中声明。
- [docs-only](examples/docs-only/docs.yml)：没有 package.json 或 npm 发布，从 main 部署文档。
- [release-assets](examples/release-assets/publish.yml) 从同一提交发布 ZIP 和 SHA-256 校验文件，无需 npm 包。
- [multi-site](examples/multi-site/docs.yml)：两个 npm workspace 站点的蓝图，分别使用独立产物、环境和 Cloudflare 目标；需提供 workspace 和各站点受 Git 跟踪的 Wrangler 配置。

前四个样例可直接运行。发布前按[接入指南](docs/adoption.zh-CN.md)替换示例包名和仓库元数据。

[Matrix](examples/matrix/publish.yml) 和 [RSP](examples/rsp/publish.yml) 演示项目策略：必需 CI、显式 mise/pnpm、发布后部署，以及在取得部署并发锁后检查最新稳定版本。部署适配器本身不要求 npm 或 GitHub Release。

## 发布版本

使用项目已安装的 CLI，预设和版本要求见 [release-it 配置](docs/release-it.zh-CN.md)。

只预览版本和发布说明：

```sh
pnpm exec release-it 0.4.0 --ci --dry-run
```

确认正式发布时才去掉 `--dry-run`：release-it 更新版本和 changelog、提交、打标签并推送。标签推送触发 CI：校验提交、发布 npm，再用标签中的 changelog 创建 GitHub Release；稳定版随后部署文档。详见[发布](docs/releasing.zh-CN.md)。

## 开发

```sh
mise install
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check
```

`pnpm check` 重新生成分发文件，再运行测试和 lint。生成文件的变化应与源码一起审查；检查覆盖范围见[验证指南](docs/verification.zh-CN.md)。
