import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const files = ['.github/xova.json', '.github/workflows/ci.yml', '.github/workflows/publish.yml']
const downloads = {
  'zh-cn': {
    section: '配置样例',
    title: '从 CI 下载到标签发布',
    intro: '同一个项目用两份工作流交付源码 ZIP 和校验和。提交样例中的 `CHANGELOG.md`，保留 `.github/` 的目录结构，将 `XOVA_ACTIONS_SHA` 替换为 `xova-dev/actions` 中已通过 CI 的完整提交 SHA。',
    headings: ['项目配置', '日常 CI', '标签发布'],
    notes: ['本例只需 Git、unzip 和 sha256sum。替换项目检查、构建命令及附件清单即可用于 APK 等其他文件。', 'PR、main 推送和每夜定时使用同一套检查。构建在检查通过后开始，下载 Actions 产物并打开 `payload/` 即可测试。只需代码检查时可省略 build job。', '标签运行复用同一 SHA 的完整 CI，未命中就补跑，再用相同配置重新构建并传递本次运行的附件 ID。只发版本说明时，设 `"github-release": {}`，让 publish 直接依赖 verify 并传其 SHA，省略 build 和附件 ID。'],
    links: '可选交付见[发布 npm 包](/zh-cn/guides/releasing)和[独立或随稳定版部署](/zh-cn/guides/deployment)。',
  },
  'en': {
    section: 'Examples',
    title: 'From CI downloads to tagged releases',
    intro: 'Two workflows share a project configuration for a source ZIP and checksum. Commit the example’s `CHANGELOG.md`, keep the `.github/` directory structure and replace `XOVA_ACTIONS_SHA` with the full SHA of a commit that passed CI in `xova-dev/actions`.',
    headings: ['Project configuration', 'Daily CI', 'Tag publication'],
    notes: ['The example uses Git, unzip and sha256sum. Set your own checks, build command and asset list for APKs or other files.', 'Pull requests, pushes to main and nightly runs use the same checks. The build waits for them to pass. Download the Actions artifact and open `payload/` to test it. For checks alone, omit the build job.', 'Reuse full CI at the tag SHA or run the full check on a miss. Rebuild with the same configuration and publish the files by their same-run artifact ID. For notes alone, set `"github-release": {}`, make publish depend on verify and pass its SHA. Omit build and the attachment ID.'],
    links: 'For optional delivery, see [npm publication](/en/guides/releasing) and [standalone or stable-release deployment](/en/guides/deployment).',
  },
}

const monorepo = {
  'zh-cn': {
    title: 'Monorepo 包与文档站',
    intro: '这个 pnpm workspace 包含私有的 `packages/core`、可发布的 `packages/widget` 和独立的 `apps/docs`。复制整个目录，包括根锁文件和 `mise.toml`。接入时替换包名、仓库地址和标签前缀，并将 `XOVA_ACTIONS_SHA` 替换为 `xova-dev/actions` 中已通过 CI 的完整提交 SHA。',
    headings: ['项目配置', '日常 CI', '标签发布'],
    notes: ['从 widget 子目录使用根锁文件安装依赖，运行整个 workspace 的检查。widget 构建时将 core 打入包内，再在 workspace 外安装并导入生成的 tarball。网站在 apps/docs 中单独构建。', 'PR 和 main 推送在检查通过后构建可下载的网站。若希望 main 推送部署到 GitHub Pages，将仓库变量 `DOCS_CHANNEL` 设为 `main`，并在 Pages 设置中选择 GitHub Actions。', '推送 `widget@1.2.0` 这样的标签会复用或补跑同一提交的 CI，再发布 widget 到 npm，并使用包目录的 CHANGELOG 创建 GitHub Release。默认并行构建网站，稳定版 Release 发布后再部署。示例使用 `deployment-policy: always`，重跑较早稳定标签的部署也可能将 Pages 切回旧版。设置 `DOCS_CHANNEL=main` 后，标签工作流会跳过网站构建和部署。'],
    links: '创建版本标签见[发布指南](/zh-cn/guides/releasing)。',
  },
  'en': {
    title: 'Monorepo package and documentation site',
    intro: 'This pnpm workspace contains a private `packages/core`, a publishable `packages/widget` and an independent `apps/docs`. Copy the full directory, including its root lockfile and `mise.toml`. Replace the package name, repository and tag prefix, and replace `XOVA_ACTIONS_SHA` with the full SHA of a commit that passed CI in `xova-dev/actions`.',
    headings: ['Project configuration', 'Daily CI', 'Tag publication'],
    notes: ['Install from the widget directory using the root lockfile and check the whole workspace. The widget bundles core, then installs and imports the packed tarball outside the workspace. The site builds separately in apps/docs.', 'Pull requests and pushes to main build a downloadable site after checks pass. To deploy main pushes to GitHub Pages, set the repository variable `DOCS_CHANNEL` to `main` and select GitHub Actions in Pages settings.', 'A tag such as `widget@1.2.0` reuses or runs CI at the tag commit, publishes the widget to npm and creates a GitHub Release from the package changelog. By default the site builds alongside publication and deploys after a stable Release. With `deployment-policy: always`, rerunning deployment for an older stable tag can put that version back on Pages. Setting `DOCS_CHANNEL=main` skips the site build and deployment on tags.'],
    links: 'See the [release guide](/en/guides/releasing) to prepare the tag.',
  },
}

export function prepareExamples({ contentDir = join(root, 'docs/content') } = {}) {
  const projects = { downloads, monorepo }
  const paths = []
  for (const locale of ['en', 'zh-cn']) {
    const output = join(contentDir, locale, 'examples')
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
