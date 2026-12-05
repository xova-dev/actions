import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')
const examples = [
  {
    slug: 'project',
    'zh-cn': {
      title: '检查代码与构建文档',
      description: '用两个 job 分别运行项目测试和构建文档，共用一份 xova.json。',
      setup: '将 `examples/npm-package` 和 `examples/docs-only` 换成项目的测试和文档目录，调整对应命令。调用 `check.yml` 时，测试选 `code`，文档构建选 `artifact`。',
    },
    en: {
      title: 'Check code and build docs',
      description: 'Run tests and build docs in separate jobs using the same xova.json.',
      setup: 'Replace `examples/npm-package` and `examples/docs-only` with your test and docs directories and adjust their commands. Call `check.yml` with `code` for tests and `artifact` for docs.',
    },
  },
  {
    slug: 'npm-package',
    'zh-cn': {
      title: '发布 npm 包',
      description: '从版本标签发布仓库根目录的 npm 包，并在发布前测试实际打包的 tarball。',
      setup: '`node check-package.mjs` 测试打好的 npm 包。把 `npm.tarball-verify-command` 换成你项目的测试命令，用 `TARBALL` 读取归档。`npm.environment` 要与 [npm Trusted Publishing 登记的环境](/zh-cn/guides/releasing#npm-trusted-publishing)一致。',
    },
    en: {
      title: 'Publish an npm package',
      description: 'Publish an npm package from the repository root on a version tag and test the packed tarball before publication.',
      setup: '`node check-package.mjs` tests the packed npm package. Set `npm.tarball-verify-command` to your own test command and read the archive from `TARBALL`. Set `npm.environment` to the environment registered with [npm Trusted Publishing](/en/guides/releasing#npm-trusted-publishing).',
    },
  },
  {
    slug: 'subpackage',
    'zh-cn': {
      title: '发布子目录中的包',
      description: '用包专属标签发布子目录中的 npm 包，例如用 widget@1.0.0 发布 packages/widget。',
      setup: '将 `setup.working-directory` 指向包目录，并同步更新 `npm.tag-prefix` 和 `publish.yml` 中的 `widget@*` 标签过滤条件。',
    },
    en: {
      title: 'Publish a subpackage',
      description: 'Publish an npm package from a subdirectory with a package-specific tag, such as widget@1.0.0 for packages/widget.',
      setup: 'Point `setup.working-directory` at your package. Update `npm.tag-prefix` and the `widget@*` tag filter in `publish.yml` together.',
    },
  },
  {
    slug: 'release-assets',
    'zh-cn': {
      title: '发布 GitHub Release 附件',
      description: '项目生成 ZIP 和校验和后，将已验证的文件附加到对应标签的 GitHub Release。',
      setup: '若重命名 `source.zip` 或 `source.zip.sha256`，同步更新 `github-release.assets`。将同次运行的构建产物 ID 传给发布任务的 `release-artifact-id`。',
    },
    en: {
      title: 'Publish GitHub Release assets',
      description: 'Attach a verified ZIP and checksum to the GitHub Release for the tag that produced them.',
      setup: 'If you rename `source.zip` or `source.zip.sha256`, update `github-release.assets` to match. Pass the artifact ID from the same run’s build to the publish job as `release-artifact-id`.',
    },
  },
  {
    slug: 'docs-only',
    files: ['.github/xova.json', 'docs.yml', '.github/xova-cloudflare-pages.json'],
    'zh-cn': {
      title: '部署独立文档站',
      description: '推送到 main 后构建文档并部署到 GitHub Pages，无需发布软件包。',
      setup: '使用 GitHub Pages 时，把 `docs.yml` 放在 `.github/workflows/` 下，再把 `.github/xova.json` 里的构建命令和输出目录换成站点实际使用的值。',
      alternative: '使用 Cloudflare Pages 时，将下方 `project-name` 改为已有 Pages 项目名。构建和部署 job 的 `with.config-file` 都设为 `.github/xova-cloudflare-pages.json`。部署 job 仅需 `contents: read`，并通过 `secrets` 显式传入 `CLOUDFLARE_ACCOUNT_ID` 和具有 Pages 写权限的 `CLOUDFLARE_API_TOKEN`。',
    },
    en: {
      title: 'Deploy a documentation site',
      description: 'Build and deploy docs to GitHub Pages on pushes to main without publishing a package.',
      setup: 'For GitHub Pages, put `docs.yml` in `.github/workflows/` and set your site’s build command and output directory in `.github/xova.json`.',
      alternative: 'For Cloudflare Pages, set `project-name` below to an existing Pages project. Set `with.config-file` to `.github/xova-cloudflare-pages.json` in both jobs. Give the deploy job only `contents: read` and explicitly pass `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with Pages write access through `secrets`.',
    },
  },
  {
    slug: 'multi-site',
    files: ['docs.yml', '.github/xova-handbook.json', '.github/xova-api.json'],
    'zh-cn': {
      title: '部署多个站点',
      description: '从同一仓库分别构建并部署手册站和 API 站，每个站点使用独立的配置和产物。',
      setup: '`docs.yml` 里的 `matrix.site` 决定每个站点使用哪份配置。套用这个样例时，每个站点都需要自己的 workspace、构建脚本和 Wrangler 配置。',
    },
    en: {
      title: 'Deploy multiple sites',
      description: 'Build and deploy a handbook and an API site from one repository, with a separate configuration and artifact for each site.',
      setup: 'In `docs.yml`, `matrix.site` selects the configuration for each site. Supply a workspace, build script and Wrangler configuration for each of your sites.',
    },
  },
  {
    slug: 'matrix',
    files: ['publish.yml', 'checks.yml', 'ci.yml', 'xova.json'],
    'zh-cn': {
      title: '跨平台发布前检查（Matrix）',
      description: '在候选提交上完成 Matrix 的系统、Node 和 Electron 检查后，再发布软件包。',
      setup: '`publish.yml` 先查标签指向的提交是否已通过完整 CI。如果没有可复用的结果，就运行 `checks.yml` 里的跨平台测试。按项目支持的平台和版本修改 `checks.yml`，再把 `xova.json` 中的检查和打包命令换成自己的脚本。',
    },
    en: {
      title: 'Cross-platform release checks (Matrix)',
      description: 'Run the Matrix OS, Node and Electron checks on the release candidate before publishing the package.',
      setup: '`publish.yml` checks whether the tagged commit has already passed full CI. If no run qualifies, it runs the cross-platform tests in `checks.yml`. Edit that file to match the platforms and versions you support, then set your check and packaging commands in `xova.json`.',
    },
  },
  {
    slug: 'rsp',
    files: ['publish.yml', 'xova.json', 'ci.yml', 'docs-preview.yml'],
    'zh-cn': {
      title: '复用完整 CI 并预览文档（RSP）',
      description: '发布时复用标签提交上已通过的完整 CI，也可为指定提交手动部署文档预览。',
      setup: '`publish.yml` 找不到可复用的 CI 结果时，会在标签指向的提交上补跑完整检查。在 `xova.json` 中填写项目的检查命令，用 `code.docs-only-paths` 指定只影响文档的路径。如果还需要手动预览，再配置预览凭据和 `XOVA_DOCS_PREVIEW_WORKER`。',
    },
    en: {
      title: 'Reuse full CI and preview docs (RSP)',
      description: 'Reuse successful full CI for the tagged commit at release time, or manually deploy a docs preview for a specific commit.',
      setup: 'If no CI run qualifies for reuse, `publish.yml` runs the full check on the tagged commit. In `xova.json`, set your check commands and list the paths that affect only documentation under `code.docs-only-paths`. Manual previews also need preview credentials and `XOVA_DOCS_PREVIEW_WORKER`.',
    },
  },
]

export function prepareExamples({ catalog = examples, contentDir = join(root, 'docs/content') } = {}) {
  const repository = 'https://github.com/xova-dev/actions'
  const inputs = new Set()
  for (const locale of ['zh-cn', 'en']) {
    const zh = locale === 'zh-cn'
    const outputDir = join(contentDir, locale, 'examples')
    const pages = new Set()
    mkdirSync(outputDir, { recursive: true })
    writeFileSync(join(outputDir, '.navigation.yml'), `title: ${zh ? '配置样例' : 'Examples'}\n`)
    for (const [index, example] of catalog.entries()) {
      const { slug } = example
      const { title, description, setup, alternative } = example[locale]
      const directory = `examples/${slug}`
      const configs = readdirSync(join(root, directory)).filter(file => file === 'xova.json' || file.endsWith('.yml')).sort()
      const github = join(root, directory, '.github')
      if (existsSync(github)) {
        configs.unshift(...readdirSync(github).filter(file => file.endsWith('.json')).sort().map(file => `.github/${file}`))
      }
      const blocks = (example.files ?? configs).map((file, index) => {
        const path = `${directory}/${file}`
        inputs.add(join(root, path))
        const workflow = file.endsWith('.yml')
        const target = workflow ? `.github/workflows/${file}` : `.github/${file.split('/').pop()}`
        const code = `\`\`\`${workflow ? 'yaml' : 'json'} [${target}]\n${read(path).trimEnd()}\n\`\`\``
        const folded = ['matrix', 'rsp'].includes(slug) && index > 0
        const body = folded ? `::collapsible{name="${file}"}\n${code}\n::` : code
        const note = alternative && file === '.github/xova-cloudflare-pages.json' ? `${alternative}\n\n` : ''
        return `## ${file}\n\n${note}${body}\n\n[${zh ? '查看源文件' : 'View source'}](${repository}/blob/main/${path})`
      })
      const tree = `${repository}/tree/main/${directory}`
      const links = zh
        ? `[查看完整样例](${tree}) · [接入工作流并固定 SHA](/zh-cn/guides/adoption)`
        : `[View the complete example](${tree}) · [Set up the workflow and pin its SHA](/en/guides/adoption)`
      const name = `${index + 1}.${slug}.md`
      writeFileSync(join(outputDir, name), `---\ntitle: ${title}\ndescription: ${JSON.stringify(description)}\n---\n\n${setup}\n\n${links}\n\n${blocks.join('\n\n')}\n`)
      pages.add(name)
    }
    for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
      if (entry.isFile() && /^\d+\..+\.md$/.test(entry.name) && !pages.has(entry.name))
        rmSync(join(outputDir, entry.name), { force: true })
    }
  }
  return [...inputs]
}
