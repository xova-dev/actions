# 项目工作流

[English](project-workflows.md) | 简体中文

在 `.github/xova.json` 中只声明一次项目命令。共享工作流负责 setup、来源校验、打包、产物验证与部署顺序；消费方保留事件入口、产品矩阵、权限和环境。

| 路径 | 共享入口 | 副作用 |
| --- | --- | --- |
| 代码检查 | `check.yml`，kind=code | 安装依赖并检查源码，不发布、不部署。 |
| 文档检查 | `check.yml`，kind=docs | 检查、构建并上传绑定来源的站点，不部署。 |
| 发布前复用 CI | `ci-lookup.yml` | 复用原生 SHA 的完整 CI。设置 `run-check-on-miss: true` 可在未命中时执行完整 `check.yml`。 |
| 包发布 | `release.yml`，config-file | 校验 tag/SHA/changelog、构建文档、发布 npm、创建 GitHub Release；独立部署任务可使用 `release-docs`。 |
| 独立文档发布 | `docs-deploy.yml`，config-file | 验证并部署同次运行中已检查的站点，没有 npm 路径。 |
| 手动 Workers 预览 | `docs-preview.yml`，source-sha | 检查并构建一次，或复用同次运行的指定产物，返回预览部署 URL。 |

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
    "package-verify-command": "pnpm test:pack"
  },
  "docs": {
    "provider": "github-pages",
    "check-command": "pnpm docs:typecheck",
    "build-command": "pnpm docs:build",
    "site-directory": "docs/.vitepress/dist",
    "environment-name": "github-pages",
    "concurrency-group": "github-pages",
    "deployment-policy": "latest-stable"
  }
}
```

可编辑的 [Valibot 定义](../config/project.mjs) 负责字段、默认值和任务必填规则。pnpm build 使用官方 @valibot/to-json-schema 转换器生成[输入 JSON Schema](../config/project.schema.json)，并由 esbuild 打包运行时解析器，CI 比对两类生成产物。消费方无需安装工具库依赖，未知字段、错误类型和无效选择在命令前失败。消费配置必须位于精确、干净的来源提交中并受 Git 跟踪，不作为可执行模块导入。

setup 默认使用 Node 24、npm ci 和仓库根目录。文档默认继承其工作目录与安装命令，也可单独覆盖。纯文档项目可省略 code/npm；纯 npm 项目可省略 docs，不按产品名称设置特殊分支。

### 依赖缓存

省略缓存配置时，`check.yml` 在工具链就绪后，只检查当前代码或文档任务的依赖安装目录。`npm-shrinkwrap.json` 和 `package-lock.json` 启用 npm 缓存，两者共存时优先使用前者。`pnpm-lock.yaml` 在 `PATH` 中有 `pnpm` 时启用 pnpm 缓存。两种包管理器的锁文件同时存在，或都不存在时，跳过依赖缓存。

显式设置 `setup.cache` 可以指定要启用的缓存。`npm`、`pnpm`、`uv` 的值是相对于检出根目录的锁文件路径或 glob。例如 `{"pnpm":"pnpm-lock.yaml","npm":"pnpm-lock.yaml","uv":"tests/skills/uv.lock"}` 启用三份下载缓存。文档继承 `setup.cache`，也可用 `docs.cache` 整体替换。显式 `{}` 关闭依赖缓存。npm 发布任务只使用 `setup.cache` 显式指定的缓存。

Setup 先恢复选定工具链。启用 npm 或 pnpm 缓存时，setup 在依赖安装目录运行 `npm config get cache` 或 `pnpm store path --silent`，将实际目录和选定锁文件的摘要交给 `actions/cache`。自动识别的锁文件按字面路径匹配，显式配置仍支持 glob。uv 的缓存键包含 OS、架构、工具链文件和 uv 锁文件摘要。启用的 uv 模式必须匹配文件，不另装第二份 uv。npm 缓存同时导出 `NPM_CONFIG_CACHE`，供显式接受该设置的消费者子进程使用；隔离消费项目应接受该选择，或保留自己的缓存。

代码或文档检查启用 pnpm 缓存时，还会按操作系统、架构和选定锁文件的摘要精确恢复 `lockfile-verified.jsonl`。未命中时，检查会在安装成功后、执行项目检查前保存这一个文件。保存时沿用 `pnpm/setup` 的校验规则，要求安装前的记录完整保留，且一次安装命令最多新增一条记录。如果当前 pnpm 无法通过 `pnpm cache path` 返回元数据目录，检查仍使用 store 缓存。自动识别和显式配置的 pnpm 缓存都遵循这套规则。

缓存命中与未命中都执行锁定安装及选定检查。源码、node_modules、Python 虚拟环境、构建输出、测试结果和发布凭据不进入这些依赖缓存；最终来源与同一 tarball 校验保持不变。uv 缓存是可选项，为其他项目启用前应比较恢复、上传与重新下载 wheel 的实际耗时。

### 任务必填项

必填项跟随所选任务：

| 任务 | 结构 Schema 之外的必填项 |
| --- | --- |
| code | code.check-command。 |
| docs | docs.check-command、docs.build-command 和 docs.site-directory，provider=none 时也需要。 |
| release | npm.verify-command；仅当 docs.provider 不是 none 时要求上述三项文档构建配置。 |
| deploy | 选择 `github-pages`、`cloudflare-workers` 或 `cloudflare-pages`。Workers 从 `docs.working-directory` 读取 `docs.wrangler-config`，默认文件为 `wrangler.jsonc`。Cloudflare Pages 必须提供 `docs.pages-project-name`。 |

未使用的区块可以省略其任务专属命令。任一区块的未知字段、错误类型和显式无效值仍会报错，默认值及文档继承不变。生成的 JSON Schema 描述结构规则；task 来自工作流输入，因此由解析器执行上表的任务规则。

每个 check 任务仅在初始精确来源门禁中读取、归一化一次项目 JSON。安装后，代码命令前通过 check-source 检查来源；docs-build 保留检查/构建两侧的来源门禁。两条路径结束后，最终 check-source 步骤再次核对受跟踪文件、暂存区和 HEAD，成功后才提供输出，不重新读取 JSON。其他任务仍独立验证自己的检出与配置；最终包候选和同一 tarball 校验独立保留。

独立文档发布在 kind=docs 检查成功后调用 docs-deploy.yml，传入 config-file，将检查输出 `source-sha` 作为 `expected-sha`，并传入同次构建输出的 `artifact-id`。原先依赖默认产物名 `documentation` 的调用方，升级时需传入构建输出。矩阵调用方可显式传入每个站点的 `artifact-name`。只有发布调用授予平台写权限。从 main 发布的站点显式选择 docs.deployment-policy=always；跟随版本发布的站点保留 latest-stable，由 `release-docs` 传递标签。适配器先校验同次运行的产物，再执行部署。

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
      kind: docs
```

PENDING_ACTIONS_SHA 是显式本地草稿标记。消费方交付前，必须替换为工具库实际交付且远端 CI 通过的完整 SHA，旧 SHA 不提供新接口。config-file 默认是 .github/xova.json。产品矩阵可以在共享代码检查成功后消费 source-sha/code-changed，OS/Node profiles 和浏览器、硬件验收仍由项目决定。

普通 CI 在一个工作流中并行安排 `code` 和 `docs`，两者没有先后依赖，使用相同的原生来源 SHA。每个选定的 CI 事件都运行文档检查，不再维护第二份带路径过滤的文档工作流。纯文档优化只影响代码任务；docs 仍检查、构建并上传产物。两条路径都只有 contents:read，不接收部署凭据。工具库自身的 `check`、`verify` 还负责测试工具库及核对两条可复用路径的输出、产物，消费方无需复制这些任务。

普通 CI 可显式开启 detect-changes，并同时声明 code.docs-only-command 和 code.docs-only-paths（Node path.matchesGlob 模式）。push 比较事件 before SHA，PR 比较合并基点。空差异、基点缺失/不可用、缺少优化配置时均完整检查。配置自身变化始终完整检查；没有基点的手动 CI 也完整执行。发布保持 detect-changes=false，提交标题或父提交 CI 成功都不豁免最终候选。输出只在检查成功后提供，代码命令后再次核对受跟踪源码、暂存区和 HEAD。

发布必须依赖消费方对精确 SHA 的完整检查。有此前置条件时，npm.verify-command 可以只生成、构建待发布包，避免在新 job 中重复 lint、类型和示例检查；没有此前置门禁时则必须包含所有必要检查。打包禁用生命周期脚本，TARBALL 检查实际发布文件，发布前再次核对 SHA-256。跨平台测试仍可能各自打包，不声称所有平台已消费同一个晋级 tarball。

### 复用同一候选的完整 CI

纯文档变更可以跳过哪些产品任务，由消费仓库决定；精简运行不算完整检查。依赖和工具缓存只做加速，命中不代表测试通过。检查偶发失败时用 GitHub 的 **Re-run failed jobs**，不重新启动整个矩阵。

[RSP](../examples/rsp/publish.yml) 为 [ci-lookup.yml](../.github/workflows/ci-lookup.yml) 设置 `run-check-on-miss: true`。`release` 依赖 `verify` 并使用其 `source-sha`。无论复用 CI 还是使用同一 `config-file` 补跑完整代码检查，`verify` 成功都会返回候选 SHA。[Matrix](../examples/matrix/publish.yml) 使用默认的仅查询模式，输出为空时运行自己的产品矩阵。

- **复用：** 在当前仓库的可信 CI 工作流中，选取候选 SHA 对应的最新一次 `push` 或 `workflow_dispatch` 运行。只有整次 CI 成功（含必需的产品矩阵），且所选运行尝试中有同一配置文件、同一 SHA 的完整代码检查成功标记，才跳过源码检查。PR、父提交或发布提交标题都不能作为依据。
- **回退：** 没有合格运行、查询故障或等待超时，就在候选 SHA 上运行消费方的完整检查。允许等待且首次查询无匹配时，最多等 5 秒，只再查一次。查找运行和等待 CI 完成共用 `wait-seconds` 预算；设为 `0` 则都不等待。
- **阻止发布：** 查询输入无效，或查询任务被意外跳过，都不能发布。需要回退时，只有完整检查成功并返回候选 SHA 才能发布。取消发布工作流会终止本次发布。

只复用源码检查。发布仍校验实际 tarball 及其来源；需要文档产物时，在本次运行中构建。

## 统一阶段与运行时输入

各入口均接受 config-file。check 还接受 kind/source-sha/detect-changes；release 接受 release-tag/expected-sha。独立部署要求 expected-sha，latest-stable 还要求 release-tag。文档产物设置不影响 npm 发布回执。

标签发布默认使用当前标签。自动部署时，单独调用 `docs-deploy.yml`，将成功发布的 `release-docs` 输出传给同名输入。其中包含已验证的源码 SHA、产物 ID、标签和配置文件。预发布和未配置文档平台的包在进入部署环境前跳过。只发布包时可省略部署任务。发布调用方授予 npm 所需的 `id-token: write` 和公告所需的 `contents: write`。部署调用方对 GitHub Pages 授予 `contents: read`、`pages: write` 和 `id-token: write`，对 Cloudflare 授予 `contents: read` 并传入平台密钥。

配置统一维护 setup、命令、平台、环境和策略。多站点分别选择受 Git 跟踪的配置文件，以及独立产物名称和 site-id，见[多站点蓝图](../examples/multi-site/docs.yml)。[接入指南](adoption.zh-CN.md)维护管理员配置，[发布指南](releasing.zh-CN.md)维护操作，[验证指南](verification.zh-CN.md)定义测试边界。

升级工具库固定版本时，在同一提交中把 `docs.provider` 的 `pages` 改为 `github-pages`，或把 `cloudflare` 改为 `cloudflare-workers`。

### Cloudflare Pages Direct Upload

选择 `cloudflare-pages`，填写已有 Pages 项目名。从 `main` 独立部署时，由调用工作流限定分支，并设置 `deployment-policy` 为 `always`。`check.yml` 和 `docs-deploy.yml` 使用同一个配置文件。部署任务需要 `contents: read`、`CLOUDFLARE_ACCOUNT_ID` 和具备 Pages 写权限的 `CLOUDFLARE_API_TOKEN`。Wrangler 将已校验的 `site/` 上传到项目的生产环境，并记录来源 SHA。若站点根目录含 `_worker.js` 文件或同名目录，适配器会在上传前报错，因为 Pages 会将其作为服务端入口。[Pages 项目配置示例](../examples/docs-only/.github/xova-cloudflare-pages.json)

### Cloudflare Workers 静态资产

`docs.site-directory` 指定构建输出。部署时校验本次运行产物的仓库、提交和摘要，再在独立目录按配置中的相对 `assets.directory` 还原站点，包含隐藏文件。使用独立 JSONC 配置，资产目录应为其子目录，省略 `main`、`build.command` 和继承配置。toolkit 通过官方 Wrangler Action 运行固定版本的 Wrangler，部署阶段无需安装或构建消费项目。

升级时移除消费方的 `docs-recover.yml` 入口，删除 `docs.deploy-command`。多站点通过 `docs.wrangler-config` 指定各自受 Git 跟踪的配置文件。

### 手动 Cloudflare Workers 预览

为每个站点设置唯一的 `docs.site-id`。[多站点示例](../examples/multi-site/docs.yml)的两个站点分别使用 `handbook` 和 `api`。在同一次手动运行中复用构建产物时，`check.yml` 的 `artifact-name` 和 `docs-preview.yml` 的 `artifact-name` 都填写 `${{ format('docs-{0}', matrix.site) }}`。这样 `handbook` 预览读取 `docs-handbook`，`api` 预览读取 `docs-api`。预览的名称参数原名为 `checked-artifact`。两个产物选择器均省略时，预览工作流构建一次，通过返回的 ID 下载。

各站点可以并行构建，同一仓库发往同一预览 Worker 的部署使用 `queue: max` 排队，逐个执行。

消费仓库可采用[手动入口示例](../examples/rsp/docs-preview.yml)，固定到已验收的 toolkit SHA。操作者填写完整提交 SHA，该提交须能从本仓库分支或 tag 到达。[docs-preview.yml](../.github/workflows/docs-preview.yml) 对该提交执行一次文档检查和构建。如果同一手动 workflow 已用 `check.yml` 构建相同 SHA 和 `docs.site-id`，让预览任务依赖成功的文档任务，传入其 `artifact-id` 输出。构建和预览调用应固定到同一 toolkit 版本。产物缺失或校验不符时运行失败。

在独立的 Cloudflare 预览账号中准备专用父 Worker，启用 workers.dev 预览 URL。在消费仓库的 `docs-preview` GitHub environment 设置 `CLOUDFLARE_PREVIEW_ACCOUNT_ID` 和 `CLOUDFLARE_PREVIEW_API_TOKEN`。先在 Cloudflare 核实该 token 的 Worker 写权限**仅限预览账号**，并且对生产账号及域名区域没有授权，再将**仓库变量** `XOVA_DOCS_PREVIEW_WORKER` 设为预览父 Worker 名称。变量留空时连构建也会跳过。入口仅接受 `workflow_dispatch`。

适配器还原已校验的资产，根据父 Worker 名称、兼容日期和 `assets.base_path` 等静态服务选项生成预览配置。它用固定预览名 `manual` 运行 `wrangler preview`，忽略 Dashboard 的基础配置，并用所选提交标记部署。生成文件不包含生产路由和绑定。工作流通过 `preview-url` 返回包含站点子路径的不可变 URL，并在运行摘要中显示完整源码 SHA 和该 URL。

预览历史提交时，核对源码请以 Cloudflare 部署 tag 或 GitHub Actions 运行摘要中的完整 SHA 为准。Cloudflare 的 `workers/commit_sha` 注解可能指向触发工作流的提交。

## 部署策略

部署任务通过环境门禁、取得并发锁后，再按下表判断是否部署：

| 策略 | 发布标签 | 文档部署条件 |
| --- | --- | --- |
| `latest-stable`（默认） | 必填 | 标签对应最新已发布的稳定 GitHub Release，且指向 `expected-sha`。较早的稳定版跳过。 |
| `always` | 已提供 | 标签对应已发布的稳定 GitHub Release，且指向 `expected-sha`；不要求是最新版本。 |
| `always` | 未提供 | 不查询 Release，部署 `expected-sha` 对应的产物，例如从 `main` 独立部署纯文档站点。 |

带标签时，草稿和预发布直接跳过，不查询最新 Release。必需的查询失败或标签与 SHA 不匹配时，任务失败，不按跳过处理。

## 上游参考

核对了 Vue core 的 [CI](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/ci.yml)、[测试](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/test.yml) 和 [发布](https://github.com/vuejs/core/blob/65eae178383289b6a9f93505ab85017460f72395/.github/workflows/release.yml)，以及 Nuxt 的 [CI](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/ci.yml)、[文档](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/docs.yml) 和 [发布](https://github.com/nuxt/nuxt/blob/fe9ca5bea14cae9a97fa60f833f043559963b355/.github/workflows/release.yml)。Vue 在标签发布时复用产品测试；Nuxt 复用 setup、按路径筛选，并用 Uppt actions 分离 pack/publish。这里采用明确归属和可复用阶段，保留当前范围的 release-it，不复制按提交消息跳过检查或 monorepo 发布 PR 自动化。[GitHub 复用指导](https://docs.github.com/en/actions/concepts/workflows-and-actions/reusing-workflow-configurations) 同样区分工作流、job 策略与 composite 步骤。
