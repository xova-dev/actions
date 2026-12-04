# 发布

[English](releasing.md) | 简体中文

先确认版本与授权，再检查消费项目发布入口和 Git 状态。release-it Changelog 插件汇总提交，不替代版本说明或迁移决策。真实交付前阅读[发布边界](adoption.zh-CN.md#发布保证与边界)和[接口范围](architecture.zh-CN.md#范围与职责)。

标准调用方使用[共享发布和部署编排](project-workflows.zh-CN.md)。产品检查先完成，工具库再验证原生候选、按需构建文档、发布已检查的 tarball，并仅在 npm 成功后部署。

独立 GitHub Release 使用[附件发布样例](../examples/release-assets/publish.yml)。若发布中断，使用原 tag、SHA 和产物重跑 GitHub Release job；人工恢复时同样先核对声明的所有附件和摘要，再公开草稿。

## 包发布

1. 检查固定的 [release-it 预设](release-it.zh-CN.md)、消费方覆盖项和目标分支。用 `--dry-run` 预览显式版本；将必要的发布说明、迁移或示例纳入源码，执行项目检查。
2. 获准正式发布后，在干净且有上游的分支运行同一命令，去掉 `--dry-run`。release-it 更新版本与 changelog、提交、打标签并推送。
3. 只有标签推送触发自动发布；保护发布标签，禁止未经授权的创建、移动或删除，不再同时监听 GitHub Release。CI 对最终候选执行检查、构建、原生 npm/pnpm 打包，通过 TARBALL 测试同一份文件，再用 OIDC 发布，不执行生命周期脚本、不重新打包。必需前置任务检查同一个 expected-sha。
4. npm 成功后，CI 用发布标签下包目录 `CHANGELOG.md` 对应版本的章节（包括迁移说明）创建 GitHub Release。章节缺失、为空或重复会在发 npm 前失败。仅稳定版使用同一 SHA 与产物部署文档；docs-only 可以独立部署。

要求操作系统/Node 矩阵时，应对精确候选完成检查，或将它们放入发布图。共享 action 不猜测必需任务，跳过或缺失不能当作成功。

## 失败恢复

- **release-it 中途失败**：重试前检查工作区、本地与远端 Git 引用和 CI。正确标签已推送但 Release 缺失时，先检查标签工作流和 npm 发布结果；不要再次升版、移动标签或重复发包。
- **检查、打包或 tarball 校验失败**：修正并重新验证候选；修改标签仍遵循项目授权。
- **检查偶发失败**：用 GitHub 的 **Re-run failed jobs**，不要重跑全部任务。
- **npm 任务成功，公告失败**：只重跑失败的公告任务。不能重跑时，先核对已发布包名、版本和原标签 SHA，再用该标签的 changelog 人工补建缺失的 Release，保留预发布标志。不覆盖冲突的 Release，也不靠重发 npm 修复公告。
- **npm 结果不明或回执失败**：不要重跑发布任务。先核对 npm 日志、registry 和 provenance；缺少回执或暂时的 404 都不能证明发布失败。确认已发包后按上条人工补公告。
- **仓库预检失败**：修正 package.json 的 repository，使其与消费项目 GitHub 仓库大小写一致，再重新验证候选。Git remote 或 Trusted Publisher 配置不能补足缺失的包元数据。
- **公告成功、文档部署失败**：原产物仍可用时，在原运行中重跑失败的部署任务。产物已过期时，先确认已发布的稳定 Release 标签和对应提交 SHA，再从可信的消费仓库工作流构建该 SHA 一次并在同次运行中部署。两个任务使用同一兼容工具库 pin 和项目配置，恢复过程无需重发 npm 或改标签。
  - **迁移前（`docs` 配置）**：沿用原工具库 SHA。用 `kind: docs` 和 `source-sha` 调用 `check.yml`，将输出的 `source-sha` 作为 `expected-sha`，连同输出的 `artifact-id` 和已确认的 `release-tag` 传给 `docs-deploy.yml`。
  - **迁移后（`artifact` 配置）**：用 `task: artifact` 和 `source-sha` 调用 `check.yml`，将输出的 `source-sha`、`artifact-id` 和已确认的 `release-tag` 传给 `deploy.yml`，指定 `target: production`。
  - 保留生产环境审批和并发门禁。`latest-stable` 会跳过已被取代的稳定版本，查看这些版本可使用[历史预览](project-workflows.zh-CN.md#预览历史版本)。

稳定版本站点在共享部署中选择 deployment-policy=latest-stable，由它在串行平台任务内部运行 check-release-eligibility，以 eligible=true 控制适配器；只有自定义 composite 组合才自行连接这些步骤。旧版本、预发布或草稿返回 false；策略先检查所选 Release 类型，再请求 latest，因此首个预发布不要求已有稳定版本。Release 不存在、API 错误或稳定候选来源不匹配仍然失败。按样例顺序执行，避免环境审批或排队使先前判断过期。

首次使用前按[接入指南](adoption.zh-CN.md#配置消费项目)配置 Trusted Publishing、环境和平台。触发工作流或通过本地测试不等于发布、部署结果，也不授予相关权限。

## 升级共享接口

固定已核实的完整 SHA。使用独立 npm、子目录、纯文档和多站点 fixture 验证 action/workflow 的输入、输出、默认行为、失败/跳过语义及产物格式，再检查受影响的 Matrix/RSP 样例。稳定接口的破坏性修改需要新的主版本，内部 lib 路径不是 API；草稿 v1 在远端验证与发布前仍是占位引用。
