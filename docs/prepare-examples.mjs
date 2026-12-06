import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const files = ['.github/xova.json', '.github/workflows/ci.yml', '.github/workflows/tag.yml']
const downloads = {
  'zh-cn': {
    section: '完整示例',
    title: '从 CI 下载到标签发布',
    intro: '同一个项目用两份工作流交付源码 ZIP 和校验和。提交样例中的 `CHANGELOG.md`，保留 `.github/` 的目录结构，将 `XOVA_ACTIONS_SHA` 替换为 `xova-dev/actions` 中已通过 CI 的完整提交 SHA。',
    headings: ['项目配置', '日常 CI', '标签发布'],
    notes: ['本例只需 Git、unzip 和 sha256sum。替换项目检查、构建命令及附件清单即可用于 APK 等其他文件。', 'PR、main 推送和每夜定时使用同一套检查。检查通过后构建，从 Actions 下载产物并打开 `payload/` 即可测试。只需检查时省略 `artifact`。', '标签运行复用或补跑同一 SHA 的完整检查，重新构建并将本次产物中的指定文件附到 Release。只发版本说明时，设 `"github-release": {}`。'],
    links: '可选交付见[发布 npm 包](/zh-cn/guides/releasing)和[独立或随稳定版部署](/zh-cn/guides/deployment)。',
  },
  'en': {
    section: 'Complete examples',
    title: 'From CI downloads to tagged releases',
    intro: 'Two workflows share a project configuration for a source ZIP and checksum. Commit the example’s `CHANGELOG.md`, keep the `.github/` directory structure and replace `XOVA_ACTIONS_SHA` with the full SHA of a commit that passed CI in `xova-dev/actions`.',
    headings: ['Project configuration', 'Daily CI', 'Tag publication'],
    notes: ['The example uses Git, unzip and sha256sum. Set your own checks, build command and asset list for APKs or other files.', 'Pull requests, main pushes and nightly runs share the same checks. After they pass, download the Actions artifact and open `payload/`. For checks alone, omit `artifact`.', 'The tag entry reuses or runs full checks for the tag SHA, rebuilds the files and attaches the listed assets from this run. For release notes alone, set `"github-release": {}`.'],
    links: 'For optional delivery, see [npm publication](/en/guides/releasing) and [standalone or stable-release deployment](/en/guides/deployment).',
  },
}

const monorepo = {
  'zh-cn': {
    title: 'Monorepo 包与文档站',
    intro: '这个 pnpm workspace 包含私有的 `packages/core`、可发布的 `packages/widget` 和独立的 `apps/docs`。复制整个目录，包括根锁文件和 `mise.toml`。接入时替换包名、仓库地址和标签前缀，并将 `XOVA_ACTIONS_SHA` 替换为 `xova-dev/actions` 中已通过 CI 的完整提交 SHA。',
    headings: ['项目配置', '日常 CI', '标签发布'],
    notes: ['从 widget 子目录使用根锁文件安装依赖，运行整个 workspace 的检查。widget 将 core 打入包内，再在 workspace 外安装并导入生成的 tarball。', '在 Pages 设置中选择 GitHub Actions。PR 按站点路径构建。main 推送时，CI 直接读取上次确认上传的 SHA，以便接手尚未部署的改动。', '推送 `widget@1.2.0` 会发布 npm 包，并用包目录的 CHANGELOG 创建 Release。若改为随稳定版部署，移除 `deployment-branch` 和 CI 的部署历史读取权限，将 `pages: write` 和 `id-token: write` 移到 tag 入口。'],
    links: '创建版本标签见[发布指南](/zh-cn/guides/releasing)。',
  },
  'en': {
    title: 'Monorepo package and documentation site',
    intro: 'This pnpm workspace contains a private `packages/core`, a publishable `packages/widget` and an independent `apps/docs`. Copy the full directory, including its root lockfile and `mise.toml`. Replace the package name, repository and tag prefix, and replace `XOVA_ACTIONS_SHA` with the full SHA of a commit that passed CI in `xova-dev/actions`.',
    headings: ['Project configuration', 'Daily CI', 'Tag publication'],
    notes: ['Install from the widget directory using the root lockfile and check the whole workspace. The widget bundles core, then installs and imports the packed tarball outside the workspace.', 'Select GitHub Actions in Pages settings. PRs build when site inputs change. On main pushes, CI reads the last confirmed upload SHA to pick up pending site changes.', 'A tag such as `widget@1.2.0` publishes the widget to npm and creates a Release from the package changelog. To deploy with stable releases, remove `deployment-branch` and the CI history grants, and move `pages: write` and `id-token: write` to the tag entry.'],
    links: 'See the [release guide](/en/guides/releasing) to prepare the tag.',
  },
}

export function prepareExamples({ contentDir = join(root, 'docs/content') } = {}) {
  const projects = { downloads, monorepo }
  const paths = []
  for (const locale of ['en', 'zh-cn']) {
    const output = join(contentDir, locale, '3.examples')
    // Remove generated copies from the previous navigation order on existing checkouts.
    for (const name of [
      '.navigation.yml',
      '1.project.md',
      '1.downloads.md',
      '2.monorepo.md',
    ])
      rmSync(join(contentDir, locale, 'examples', name), { force: true })
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, '.navigation.yml'), `title: ${downloads[locale].section}\n`)
    const pages = new Set()
    for (const [name, translations] of Object.entries(projects)) {
      const guide = translations[locale]
      const directory = `examples/${name}`
      const sections = files.map((file, i) => {
        const path = join(root, directory, file)
        paths.push(path)
        const source = readFileSync(path, 'utf8').trimEnd()
        const language = file.endsWith('.json')
          ? 'json'
          : 'yaml'
        return `## ${guide.headings[i]}\n\n${guide.notes[i]}\n\n\`\`\`${language} [${file}]\n${source}\n\`\`\``
      })
      const page = `${pages.size + 1}.${name}.md`
      pages.add(page)
      const link = `[${locale === 'en'
        ? 'Complete project'
        : '完整项目'}](https://github.com/xova-dev/actions/tree/main/${directory})`
      writeFileSync(join(output, page), `---\ntitle: ${guide.title}\n---\n\n${guide.intro}\n\n${link}\n\n${sections.join('\n\n')}\n\n${guide.links}\n`)
    }
    for (const file of readdirSync(output)) {
      if (/^\d+\..+\.md$/.test(file) && !pages.has(file))
        rmSync(join(output, file))
    }
  }
  return [
    ...new Set(paths),
  ]
}
