# 项目工作流

[English](project-workflows.md) | 简体中文

在 `.github/xova.json` 中只声明一次项目命令。共享工作流负责 setup、来源校验、打包、产物验证与部署顺序；消费方保留事件入口、产品矩阵、权限和环境。

| 路径 | 共享入口 | 副作用 |
| --- | --- | --- |
| 代码检查 | `check.yml`，task=code | 安装依赖并检查源码，不发布、不部署。 |
| 组件构建 | `check.yml`，task=artifact | 检查、构建并上传绑定源码 SHA 的静态站点或 Worker bundle。 |
| 发布前复用 CI | `check-ci.yml` | 复用原生 SHA 的完整 CI。设置 `run-check-on-miss: true` 可在未命中时执行完整 `check.yml`。 |
| 版本发布 | `publish.yml` | 验证标签和 changelog，按配置发布 npm 包，再公开 GitHub Release 及其附件。 |
| 生产部署 | `deploy.yml`，target=production（默认） | 按配置的生产策略部署指定产物。 |
| Workers 预览 | `deploy.yml`，target=preview | 将已有静态产物部署到预览 Worker，返回不可变的 `url`。 |

这些入口保留独立权限边界，PR 检查只需 contents:read。所有标准工作流使用 config-file（默认 .github/xova.json），显式空值或文件缺失均失败。命令、setup 和部署参数以该文件为准，不提供工作流输入覆盖或回退；自定义任务/runner 直接组合底层操作 actions。运行时标签、预期 SHA、产物名称和保留天数继续使用显式输入。

```json
{
  "schemaVersion": 1,
  "setup": {
    "toolchain": "mise",
    "install-command": "pnpm install --frozen-lockfile"
  },
  "code": {
    "check-command": "pnpm check"
  },
  "npm": {
    "package-manager": "pnpm",
    "verify-command": "pnpm build",
    "tarball-verify-command": "pnpm test:pack"
  },
  "artifact": {
    "provider": "github-pages",
    "check-command": "pnpm docs:typecheck",
    "build-command": "pnpm docs:build",
    "output-directory": "docs/.vitepress/dist",
    "environment": "github-pages",
    "concurrency-group": "github-pages",
    "deployment-policy": "latest-stable"
  }
}
```

可编辑的 [Valibot 定义](../config/project.mjs) 负责字段、默认值和任务必填规则。pnpm build 使用官方 @valibot/to-json-schema 转换器生成[输入 JSON Schema](../config/project.schema.json)，并由 esbuild 打包运行时解析器，CI 比对两类生成产物。消费方无需安装工具库依赖，未知字段、错误类型和无效选择在命令前失败。消费配置必须位于精确、干净的来源提交中并受 Git 跟踪，不作为可执行模块导入。

setup 默认使用 Node 24、npm ci 和仓库根目录。文档默认继承其工作目录与安装命令，也可单独覆盖。纯文档项目可省略 code/npm；纯 npm 项目可省略 docs，不按产品名称设置特殊分支。

### GitHub Release 附件

[独立发布样例](../examples/release-assets/publish.yml) 从已验证的提交构建 ZIP 和校验文件。只发布版本说明时，配置 `"github-release": {}` 即可。版本来自标签（默认 `v` 前缀加 SemVer），说明取自 `setup.working-directory` 下受 Git 跟踪的 `CHANGELOG.md`。配置 npm 时沿用 `npm.tag-prefix`；独立项目可以设置 `github-release.tag-prefix`。独立发布无需 `package.json` 或依赖安装。

要分发 APK 等附件，在消费项目自己的 job 中完成构建、签名和验证，再用 `artifact-pack`（`kind: release-assets`，默认 `component: app`）上传产物目录。将同一次运行的 ID 传给 `publish.yml` 的 `release-artifact-id`，在 `github-release.assets` 中列出要公开的文件。每个名字对应目录根部的一个文件，区分大小写。没有要发布的附件时，省略 `release-artifact-id`。npm 专属的版本、tarball 摘要和回执输出仅在 npm 成功后有值。

发布器核对产物的仓库、SHA 和摘要，创建草稿，上传选定文件，核对 GitHub 返回的 SHA-256，再公开版本。中断后重跑失败的 GitHub Release job，复用匹配的草稿和已上传文件。显式声明清单时（包括 `[]`），已公开版本的附件须与清单完全一致。npm 项目省略清单时，重跑只核对已公开版本的标签、来源、说明和预发布状态，保留消费方自行添加的附件。`source-sha` 优先返回 npm 的发布输出，即使后续 GitHub Release 失败也可用于核对；独立发布时使用 GitHub Release 的输出。自定义 job 可直接调用 `publish-github-release`，使用 `contents: write` 并传入 `GH_TOKEN`。

### 依赖缓存

省略缓存配置时，`check.yml` 在工具链就绪后，只检查当前代码或文档任务的依赖安装目录。`npm-shrinkwrap.json` 和 `package-lock.json` 启用 npm 缓存，两者共存时优先使用前者。`pnpm-lock.yaml` 在 `PATH` 中有 `pnpm` 时启用 pnpm 缓存。两种包管理器的锁文件同时存在，或都不存在时，跳过依赖缓存。

显式设置 `setup.cache` 可以指定要启用的缓存。`npm`、`pnpm`、`uv` 的值是相对于检出根目录的锁文件路径或 glob。例如 `{"pnpm":"pnpm-lock.yaml","npm":"pnpm-lock.yaml","uv":"tests/skills/uv.lock"}` 启用三份下载缓存。文档继承 `setup.cache`，也可用 `artifact.cache` 整体替换。显式 `{}` 关闭依赖缓存。npm 发布任务只使用 `setup.cache` 显式指定的缓存。

Setup 先恢复选定工具链。启用 npm 或 pnpm 缓存时，setup 在依赖安装目录运行 `npm config get cache` 或 `pnpm store path --silent`，将实际目录和选定锁文件的摘要交给 `actions/cache`。自动识别的锁文件按字面路径匹配，显式配置仍支持 glob。uv 的缓存键包含 OS、架构、工具链文件和 uv 锁文件摘要。启用的 uv 模式必须匹配文件，不另装第二份 uv。npm 缓存同时导出 `NPM_CONFIG_CACHE`，供显式接受该设置的消费者子进程使用；隔离消费项目应接受该选择，或保留自己的缓存。

代码或文档检查启用 pnpm 缓存时，还会按操作系统、架构和选定锁文件的摘要精确恢复 `lockfile-verified.jsonl`。未命中时，检查会在安装成功后、执行项目检查前保存这一个文件。保存时沿用 `pnpm/setup` 的校验规则，要求安装前的记录完整保留，且一次安装命令最多新增一条记录。如果当前 pnpm 无法通过 `pnpm cache path` 返回元数据目录，检查仍使用 store 缓存。自动识别和显式配置的 pnpm 缓存都遵循这套规则。

缓存命中与未命中都执行锁定安装及选定检查。源码、node_modules、Python 虚拟环境、构建输出、测试结果和发布凭据不进入这些依赖缓存；最终来源与同一 tarball 校验保持不变。uv 缓存是可选项，为其他项目启用前应比较恢复、上传与重新下载 wheel 的实际耗时。

### 任务必填项

必填项跟随所选任务：

| 任务 | 结构 Schema 之外的必填项 |
| --- | --- |
| code | code.check-command。 |
| artifact | artifact.check-command、artifact.build-command 和 artifact.output-directory，provider=none 时也需要。 |
| publish | 配置 `github-release` 或 `npm`。配置 npm 时必须提供 `npm.verify-command`。`build-deploy-artifact: true` 将组件构建设为发布的前置条件。 |
| deploy | `artifact.provider` 选择平台。Cloudflare Pages 需要 `project-name`。Workers 的 `static` 从源码读取配置，`bundle` 需要 `worker-name` 并从产物读取配置。 |

未使用的区块可以省略其任务专属命令。任一区块的未知字段、错误类型和显式无效值仍会报错，默认值及文档继承不变。生成的 JSON Schema 描述结构规则；task 来自工作流输入，因此由解析器执行上表的任务规则。

每个 check 任务仅在初始精确来源门禁中读取、归一化一次项目 JSON。安装后，两条路径都在执行项目命令前通过 `check-source` 核对来源。产物路径按配置执行检查和构建，随后由 `artifact-pack` 在打包时再次核对源码。两条路径结束后，最终 check-source 步骤再次核对受跟踪文件、暂存区和 HEAD，成功后才提供输出，不重新读取 JSON。其他任务仍独立验证自己的检出与配置；最终包候选和同一 tarball 校验独立保留。

将同一次成功构建返回的 `source-sha` 和 `artifact-id` 传给 `deploy.yml`。矩阵调用方也可以用每个组件唯一的 `artifact-name` 选择产物。平台写权限只授予部署 job。从 `main` 独立部署时选择 `artifact.deployment-policy: always`。

```yaml
jobs:
  code:
    permissions:
      contents: read
    uses: xova-dev/actions/.github/workflows/check.yml@PENDING_ACTIONS_SHA
  docs:
    permissions:
      contents: read
    uses: xova-dev/actions/.github/workflows/check.yml@PENDING_ACTIONS_SHA
    with:
      task: artifact
```

PENDING_ACTIONS_SHA 是显式本地草稿标记。消费方交付前，必须替换为工具库实际交付且远端 CI 通过的完整 SHA，旧 SHA 不提供新接口。config-file 默认是 .github/xova.json。产品矩阵可以在共享代码检查成功后消费 source-sha/full-code-check-required，OS/Node profiles 和浏览器、硬件验收仍由项目决定。

普通 CI 在一个工作流中并行安排 `code` 和 `docs`，两者没有先后依赖，使用相同的原生来源 SHA。每个选定的 CI 事件都运行文档检查，不再维护第二份带路径过滤的文档工作流。纯文档优化只影响代码任务；docs 仍检查、构建并上传产物。两条路径都只有 contents:read，不接收部署凭据。工具库自身的 `check`、`verify` 还负责测试工具库及核对两条可复用路径的输出、产物，消费方无需复制这些任务。

普通 CI 可显式开启 detect-changes，并同时声明 code.docs-only-command 和 code.docs-only-paths（Node path.matchesGlob 模式）。push 比较事件 before SHA，PR 比较合并基点。空差异、基点缺失/不可用、缺少优化配置时均完整检查。配置自身变化始终完整检查；没有基点的手动 CI 也完整执行。发布保持 detect-changes=false，提交标题或父提交 CI 成功都不豁免最终候选。输出只在检查成功后提供，代码命令后再次核对受跟踪源码、暂存区和 HEAD。

发布必须依赖消费方对精确 SHA 的完整检查。有此前置条件时，npm.verify-command 可以只生成、构建待发布包，避免在新 job 中重复 lint、类型和示例检查；没有此前置门禁时则必须包含所有必要检查。打包禁用生命周期脚本，TARBALL 检查实际发布文件，发布前再次核对 SHA-256。跨平台测试仍可能各自打包，不声称所有平台已消费同一个晋级 tarball。

### 复用同一候选的完整 CI

纯文档变更可以跳过哪些产品任务，由消费仓库决定；精简运行不算完整检查。依赖和工具缓存只做加速，命中不代表测试通过。检查偶发失败时用 GitHub 的 **Re-run failed jobs**，不重新启动整个矩阵。

[RSP](../examples/rsp/publish.yml) 为 [check-ci.yml](../.github/workflows/check-ci.yml) 设置 `run-check-on-miss: true`。`release` 依赖 `verify` 并使用其 `source-sha`。无论复用 CI 还是使用同一 `config-file` 补跑完整代码检查，`verify` 成功都会返回候选 SHA。[Matrix](../examples/matrix/publish.yml) 使用默认的仅查询模式，输出为空时运行自己的产品矩阵。

- **复用：** 在当前仓库的可信 CI 工作流中，选取候选 SHA 对应的最新一次 `push` 或 `workflow_dispatch` 运行。只有整次 CI 成功（含必需的产品矩阵），且所选运行尝试中有同一配置文件、同一 SHA 的完整代码检查成功标记，才跳过源码检查。PR、父提交或发布提交标题都不能作为依据。
- **回退：** 没有合格运行、查询故障或等待超时，就在候选 SHA 上运行消费方的完整检查。允许等待且首次查询无匹配时，最多等 5 秒，只再查一次。查找运行和等待 CI 完成共用 `wait-seconds` 预算；设为 `0` 则都不等待。
- **阻止发布：** 查询输入无效，或查询任务被意外跳过，都不能发布。需要回退时，只有完整检查成功并返回候选 SHA 才能发布。取消发布工作流会终止本次发布。

只复用源码检查。发布仍校验实际 tarball 及其来源；需要文档产物时，在本次运行中构建。

## 统一阶段与运行时输入

各入口均接受 `config-file`。`check.yml` 用 `task` 选择任务，可在执行项目命令前要求 `source-sha` 可从本仓库分支或标签到达。`publish.yml` 接受 `release-tag` 和 `expected-sha`。`deploy.yml` 要求 `source-sha`，并通过 `artifact-id`、`artifact-name` 二选一定位产物。`latest-stable` 的生产部署还要求 `release-tag`。

发布成功且 `needs.release.outputs.deployable == 'true'` 时，调用 `deploy.yml`，将发布 job 输出的 `deploy-artifact-id` 传给 `artifact-id` 输入，同时传入发布输出的 `source-sha`、对应的 `release-tag` 和发布使用的 `config-file`（两边均默认为 `.github/xova.json`）。目标环境仍会判断部署策略。例如，已有更新的稳定版时，`latest-stable` 会跳过本次部署。预发布和仅发布包的流程返回 `deployable: 'false'`。使用 `provider: none` 时，组件构建成功仍返回 `deploy-artifact-id`，`deployable` 为 `'false'`。发布调用方授予 `id-token: write` 和 `contents: write`，部署调用方单独授予 GitHub Pages 权限或 Cloudflare 凭据。

配置统一维护 setup、命令、平台、环境和策略。多站点分别选择受 Git 跟踪的配置文件，以及独立产物名称和 component，见[多站点蓝图](../examples/multi-site/docs.yml)。[接入指南](adoption.zh-CN.md)维护管理员配置，[发布指南](releasing.zh-CN.md)维护操作，[验证指南](verification.zh-CN.md)定义测试边界。

升级时一起更新工具库 SHA、配置和工作流调用。将 `docs` 区块改为 `artifact`，将 `site-id`、`site-directory` 改为 `component`、`output-directory`。旧 SHA 继续使用其原有契约。

### Cloudflare Pages Direct Upload

选择 `cloudflare-pages`，填写已有 Pages 项目名。从 `main` 独立部署时，由调用工作流限定分支，并设置 `deployment-policy` 为 `always`。`check.yml` 和 `deploy.yml` 使用同一个配置文件。部署任务需要 `contents: read`、`CLOUDFLARE_ACCOUNT_ID` 和具备 Pages 写权限的 `CLOUDFLARE_API_TOKEN`。Wrangler 将已校验的 `payload/` 上传到项目的生产环境，并记录来源 SHA。若站点根目录含 `_worker.js` 文件或同名目录，适配器会在上传前报错，因为 Pages 会将其作为服务端入口。[Pages 项目配置示例](../examples/docs-only/.github/xova-cloudflare-pages.json)

### Cloudflare Workers 静态资产

`artifact.output-directory` 指定构建输出。部署时校验本次运行产物的仓库、提交和摘要，再在独立目录按配置中的相对 `assets.directory` 还原站点，包含隐藏文件。使用独立 JSONC 配置，资产目录应为其子目录，省略 `main`、`build.command` 和继承配置。toolkit 通过官方 Wrangler Action 运行固定版本的 Wrangler，部署阶段无需安装或构建消费项目。

### 预构建 Worker

下例是项目 JSON 中的 `artifact` 区块。`wrangler-config` 相对于 `output-directory`；包内可以保留 `server/` 与 `public/` 的兄弟目录布局。将路径和命令设置为项目的真实构建输出。

```json
{
  "component": "api",
  "kind": "bundle",
  "provider": "cloudflare-workers",
  "worker-name": "example-api",
  "output-directory": ".output",
  "wrangler-config": "server/wrangler.json",
  "check-command": "npm test",
  "build-command": "npm run build"
}
```

manifest 记录最终配置的相对路径。部署核对预期组件、类型、配置路径、Worker 名和整个 `payload/` 的摘要，在干净目录用固定 Wrangler 执行 `deploy --no-bundle`。包内应包含 `main`、所需模块及声明的静态资源。多模块项目在最终配置中声明模块收集规则。本入口支持生产部署，预览当前仅支持 `static`。

### 手动 Cloudflare Workers 预览

每个站点设置唯一的 `artifact.component`。[多站点示例](../examples/multi-site/docs.yml)在构建与部署两侧使用相同的站点专属 `artifact-name`。单组件调用方可以直接传构建返回的 `artifact-id`。

各站点可以并行构建，同一仓库发往同一预览 Worker 的部署使用 `queue: max` 排队，逐个执行。

[手动入口](../examples/rsp/docs-preview.yml)接收一个完整 SHA，通过 `check.yml` 的 `task: artifact` 和 `require-reachable: true` 校验来源并构建一次，再将输出的 SHA 和产物 ID 传给 [deploy.yml](../.github/workflows/deploy.yml)，指定 `target: preview`。同次运行已有产物时可直接按 ID 或名称部署。两次调用固定到同一工具库版本。

在独立的 Cloudflare 预览账号中准备专用父 Worker，启用 workers.dev 预览 URL。在消费仓库的 `docs-preview` GitHub environment 设置 `CLOUDFLARE_PREVIEW_ACCOUNT_ID` 和 `CLOUDFLARE_PREVIEW_API_TOKEN`。先在 Cloudflare 核实该 token 的 Worker 写权限**仅限预览账号**，并且对生产账号及域名区域没有授权，再将**仓库变量** `XOVA_DOCS_PREVIEW_WORKER` 设为预览父 Worker 名称。未设置变量时，手动示例会跳过构建和依赖它的预览任务。显式调用 `deploy.yml` 并指定 `target: preview` 时，变量缺失或仅含空白会导致校验失败。

适配器还原已校验的资产，根据父 Worker 名称、兼容日期和 `assets.base_path` 等静态服务选项生成预览配置。它用固定预览名 `manual` 运行 `wrangler preview`，忽略 Dashboard 的基础配置，并用所选提交标记部署。生成文件不包含生产路由和绑定。工作流通过 `url` 返回包含站点子路径的不可变 URL，并在运行摘要中显示完整源码 SHA 和该 URL。

### 预览历史版本

按**消费仓库目标提交**中跟踪的配置选择接口，调用方固定到与之匹配的完整**工具库 SHA**。

- **迁移前（`docs`）**：在保留旧调用入口及原 pin 的可信分支或标签上，手动触发消费仓库的 `docs-preview.yml`，传入历史版本的完整 `source-sha`。若该引用没有入口，可从可信的手动工作流调用固定到兼容旧 SHA 的共享 `docs-preview.yml`，传入同一参数。省略产物选择器时，旧工作流会构建所选提交。
- **迁移后（`artifact`）**：从新版手动入口传入历史版本的 `source-sha`。入口检查该提交可从消费仓库分支或标签到达，按该提交的配置构建，并将产物 ID 在同次运行中交给 `deploy.yml`。

核对预览源码请以 Cloudflare 部署 tag 或 GitHub Actions 运行摘要中的完整 SHA 为准。Cloudflare 的 `workers/commit_sha` 注解可能指向触发工作流的提交。生产站恢复见[失败恢复](releasing.zh-CN.md#失败恢复)。

## 部署策略

部署任务通过环境门禁、取得并发锁后，再按下表判断是否部署：

| 策略 | 发布标签 | 文档部署条件 |
| --- | --- | --- |
| `latest-stable`（默认） | 必填 | 标签对应最新已发布的稳定 GitHub Release，且指向 `source-sha`。较早的稳定版跳过。 |
| `always` | 已提供 | 标签对应已发布的稳定 GitHub Release，且指向 `source-sha`；不要求是最新版本。 |
| `always` | 未提供 | 不查询 Release，部署 `source-sha` 对应的产物，例如从 `main` 独立部署纯文档站点。 |

带标签时，草稿和预发布直接跳过，不查询最新 Release。必需的查询失败或标签与 SHA 不匹配时，任务失败，不按跳过处理。

## 上游参考

核对了 Vue core 的 [CI](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/ci.yml)、[测试](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/test.yml) 和 [发布](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/release.yml)，以及 Nuxt 的 [CI](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/ci.yml)、[文档](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/docs.yml) 和 [发布](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/release.yml)。Vue 在标签发布时复用产品测试；Nuxt 复用 setup、按路径筛选，并用 Uppt actions 分离 pack/publish。这里采用明确归属和可复用阶段，保留当前范围的 release-it，不复制按提交消息跳过检查或 monorepo 发布 PR 自动化。[GitHub 复用指导](https://docs.github.com/en/actions/concepts/workflows-and-actions/reusing-workflow-configurations) 同样区分工作流、job 策略与 composite 步骤。
