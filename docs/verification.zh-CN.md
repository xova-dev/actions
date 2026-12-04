# 工作流验证

[English](verification.md) | 简体中文

本地 pnpm check 生成分发文件，并执行 fixture 测试和工作流/action lint。CI 只检查分发字节，不改写文件，运行相同的 fixture/lint 覆盖。本地 fixture 替换远端 npm 发布和托管 API，不发布包或部署站点。

部署夹具让三个适配器消费同一份静态产物，并在删除源码检出目录后准备多模块 Worker。将 `XOVA_TEST_WRANGLER` 设为 [config/wrangler-version](../config/wrangler-version) 所指定版本的 `bin/wrangler.js` 绝对路径，运行 `mise exec -- node --test test/deployment-artifact.test.mjs` 可使用真实 CLI 验证 bundle 上传参数。夹具追加 `--dry-run`，逐字节核对输出的入口与依赖模块。

## 可复用工作流集成验证

[CI](../.github/workflows/ci.yml) 包含四个任务：check 验证工具库，code 和 docs 并行调用实际的 [check 工作流](../.github/workflows/check.yml)，verify 等待两条路径成功后核对输出和下载的产物。前三个产出任务互相独立。两个可复用任务使用同一提交和 `examples/project/xova.json`。代码任务使用 mise，在仓库根目录执行 `pnpm install --frozen-lockfile`。配置省略 `setup.cache`，让普通检查实际走到 pnpm 自动识别和 `lockfile-verified.jsonl` 单文件缓存。文档任务在没有包依赖的目录中跳过安装。

代码路径复用已有 npm 示例的真实断言，要求导出的 answer 等于 42。`check.yml` 的产物任务检查并构建无需 package.json 的 `examples/docs-only` 项目，再调用 `artifact-pack` 上传包含隐藏文件的输出，默认保留七天。发布流程复用同一任务。

verify 任务调用 [artifact-restore](../actions/artifact-restore/action.yml)，按产物 ID 下载并校验仓库、来源 SHA、组件、类型和内容摘要。随后核对两条 `source-sha` 输出均匹配原生 SHA，要求 `full-code-check-required` 为 true，并在还原的产物中检查预期 HTML 和 `.well-known/security.txt` 的完整字节。

本地 [CI 集成测试](../test/ci.test.mjs) 复用工作流回归的检查任务执行器，运行两条路径，再对真实 fixture 产物执行还原 action 和 CI 中的内容断言。测试拒绝导出值为 41、输出缺失或错误、跳过完整代码检查、错误仓库以及元数据/隐藏内容被修改的情况。另有反例构建摘要有效但 HTML 或安全联系人不符合预期的产物，确认内容断言能发现一致性校验之外的问题。fixture 命令清除父进程的 Node 测试执行器上下文，保证嵌套示例测试独立执行并传递断言失败。

这些任务仅使用 `contents: read`，不申请生产环境、发布/部署凭证、id-token:write 或 pages:write，不调用 publish-npm、Pages 或 Cloudflare 部署。本地边界回归检查两条检查路径、嵌套构建器及其共享 setup/配置 composite 步骤，仅允许预期的初始化与产物 action，并拒绝嵌套发布器、写权限及生产环境。已有发布门禁保持不变，生产工作流不增加发布绕过或模拟模式。

托管任务沿用 CI 的 push、pull_request 和 workflow_dispatch 事件。本地添加 YAML 不代表已经执行；首次托管验收须在获得单独授权、完成 Git 交付或修订已存在远端后的 dispatch 才能进行。

## 完整 CI 复用验证

[复用回归](../test/checked-ci.test.mjs) 执行实际 check.yml 最终来源门禁，区分完整检查、纯文档精简检查和失败检查；仅替代 GitHub API/CLI 与等待时钟。覆盖精确 SHA、仓库/事件/工作流/配置匹配、任务分页、产品矩阵失败、最新运行失败、指定 attempt、并发 rerun、等待上限及查询错误回退。用例验证共享补跑使用非默认配置，并覆盖自定义产品矩阵的发布条件。一条集成测试从复用 CI 结果走到模拟发布，并将发布摘要与消费方验证过的 tarball 摘要比对。发布器测试覆盖 tarball 校验失败。

本地 fixture 不证明 GitHub 实际任务/步骤元数据、失败 job 输出传递、超时调度、跨仓权限或等待行为已经托管验收，也不量化提速。首次接入的旧 CI 没有完整检查标记，会执行完整回退检查。

## 依赖缓存验证

依赖缓存回归执行实际 setup 步骤，替代托管缓存/工具 API 和 uv 目录查询，覆盖命中与未命中都先恢复缓存再真实安装、npm 缓存选择传到代码命令、文档缓存整体替换、没有锁文件或 uv 时关闭缓存，以及 uv 锁文件缺失或目录查询失败时在安装前停止。配置测试保留未知字段、类型拒绝，验证独立默认值和文档继承。托管 actions/cache 存储及托管提速仍需后续远端 CI 证据，本地测试不证明缓存传输或耗时收益。

## Valibot 等价验证

迁移时用 3,390 个确定性的配置/任务样例对比冻结的 Ajv 8.20.0 实现，覆盖接受/拒绝、完整默认值补全和生成的输入 JSON Schema；Valibot 源码与打包后的结果均一致。实际 Matrix 配置和独立样例配置也完成了对比。这些是回归样例，不代表对所有可能 JSON 输入的形式化证明。

该对比记录的是最初迁移时的契约。此后有意按任务收窄必填范围：未使用的 code/npm 命令和文档构建配置不再阻断无关任务。当前契约样例验证调整后的行为；默认值、未知字段报错和显式无效值检查保持不变。详见[任务必填项](project-workflows.zh-CN.md)。

首轮发现空 setup/docs 数组有七处接受差异，已通过显式 JSON 对象边界检查保留原来的拒绝行为。官方转换器不支持叠加正则，因此将两条约束合成了等价表达式；转换使用 errorMode=throw，不支持的约束不能被静默省略。按任务必填和文档继承仍由解析器处理，因为 task 属于工作流输入，不是配置字段。

相同 esbuild 设置下，未压缩校验器由 27,455 降至 14,786 字节；JSON Schema 由 2,898 增至 4,579 字节。可编辑定义、默认值和任务规则集中在 config/project.mjs，移除了 Ajv compile/standalone 生成步骤、依赖和许可证。[契约样例](../test/project-cases.mjs) 与[行为测试](../test/project-config.test.mjs) 继续保留。

pnpm build 从同一源码生成运行时 bundle 和输入 JSON Schema。pnpm build:check 拒绝过期或缺失的生成文件及许可证，不改写文件；分发测试还要求不支持的 Schema 转换在替换生成产物前失败。消费配置仍是纯 JSON，消费方无需安装工具库依赖，最终候选、tarball 和部署门禁保持不变。

## 各层验证范围

本地检查任务回归执行实际 YAML 中的配置/setup/检查/构建步骤，替代托管检出、工具初始化及产物 API，覆盖产物名称/保留天数、隐藏文件、配置空值/缺失/错误、安装/检查失败、来源变化和成功输出门禁。发布测试检查共享文档构建器，并验证公告成功后的文档来源 SHA 交接。独立样例还验证受 Git 跟踪的 JSON，包括独立 main 站点显式选择 always 策略。

检查任务每个 job 读取一次配置，独立执行来源门禁。回归拒绝安装后受跟踪文件、暂存区或 HEAD 变化，确保检查命令尚无机会将其还原；检查后到成功输出前的同类变化也会失败。文档上传后配置被修改，同样无法通过最终来源门禁。另有代码/文档用例接受其他任务未补齐的配置；配置契约样例仍在全部任务中拒绝未知字段和错误类型。

隔离下载的来源门禁 fixture 仅包含 action 元数据、CLI 和 Git helper，必须在缺少配置读取器、运行时 bundle 及 npm 模块时完成来源校验，验证依赖已经分离，而不仅是不再重复读取 JSON。

本地测试覆盖候选身份、同一 tarball 字节、原生 release-it/打包行为、发布结果报告、依赖/跳过规则和产物篡改。托管集成验证补充两条检查路径的真实 workflow_call 输出，以及文档构建的产物传输覆盖，不证明跨仓访问策略、受保护环境审批、真实 npm OIDC、发布与部署的平台执行或站点验收。这些应在消费方分别确认，不能把工具库 CI 当作生产交付。
