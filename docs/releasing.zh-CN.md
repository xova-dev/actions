# 发布

[English](releasing.md) | 简体中文

先确认版本与授权，再检查消费项目发布入口和 Git 状态。release-it Changelog 插件汇总提交，不替代版本说明或迁移决策。真实交付前阅读[发布边界](adoption.zh-CN.md#发布保证与边界)和[接口范围](architecture.zh-CN.md#范围与职责)。

标准调用方使用[共享发布/恢复编排](project-workflows.zh-CN.md)。产品检查先完成，工具库再验证原生候选、按需构建文档、发布已检查的 tarball，并仅在 npm 成功后部署。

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
- **npm 成功、文档失败**：不重复发布不可变版本；即使 npm 任务本身或整个工作流失败，也应通过日志、[保存的结果/摘要](publication-results.zh-CN.md)及 provenance 确认原生 npm 发布操作。通过薄入口在已确认发布标签上调用 docs-recover.yml，传入 published-sha；共享恢复重建该来源，将其作为 expected-sha 传给部署，不调用 npm。
- **产物过期或验证失败**：从已确认源码使用当前构建器重新构建；恢复流程在自己的运行中上传并部署新产物，不能替换为更新的 main 内容或补写虚构元数据。

稳定版本站点在共享发布/恢复中选择 deployment-policy=latest-stable，由它在串行平台任务内部运行 latest-release，以 eligible=true 控制适配器；只有自定义 composite 组合才自行连接这些步骤。旧版本、预发布或草稿返回 false；策略先检查所选 Release 类型，再请求 latest，因此首个预发布不要求已有稳定版本。Release 不存在、API 错误或稳定候选来源不匹配仍然失败。按样例顺序执行，避免环境审批或排队使先前判断过期。

首次使用前按[接入指南](adoption.zh-CN.md#配置消费项目)配置 Trusted Publishing、环境和平台。触发工作流或通过本地测试不等于发布、部署结果，也不授予相关权限。

## 升级共享接口

固定已核实的完整 SHA。使用独立 npm、子目录、纯文档和多站点 fixture 验证 action/workflow 的输入、输出、默认行为、失败/跳过语义及产物格式，再检查受影响的 Matrix/RSP 样例。稳定接口的破坏性修改需要新的主版本，内部 lib 路径不是 API；草稿 v1 在远端验证与发布前仍是占位引用。
