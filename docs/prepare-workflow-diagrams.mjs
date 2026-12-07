import { mkdirSync, writeFileSync } from 'node:fs'

function diagram(title, description, height) {
  // Keep both palettes in media queries so IPX cannot inline one over the other.
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 ${height}" role="img" aria-labelledby="title desc"><title id="title">${title}</title><desc id="desc">${description}</desc>
<style>
svg{color-scheme:light dark}
@media(prefers-color-scheme:light){svg{--ink:#1f2937;--muted:#475569;--paper:#fff;--edge:#708094;--ci:#136951;--ci-bg:#e9f6ef;--tag:#63439b;--tag-bg:#f3eefa}}
@media(prefers-color-scheme:dark){svg{--ink:#edf2f8;--muted:#bac6d7;--paper:#1c2430;--edge:#94a6bb;--ci:#99dfbe;--ci-bg:#203b32;--tag:#d5bafa;--tag-bg:#342b45}}
text{font:600 19px system-ui,sans-serif;fill:var(--ink);text-anchor:middle}.detail,.note{font-size:15px;font-weight:400;fill:var(--muted)}.entry{font:650 23px ui-monospace,monospace}.file{font:14px ui-monospace,monospace;fill:var(--muted)}.left{text-anchor:start}.category{font-size:14px;fill:var(--muted)}.section{font-size:22px}.ci{--accent:var(--ci);--tint:var(--ci-bg)}.tag{--accent:var(--tag);--tint:var(--tag-bg)}rect{fill:var(--paper);stroke:var(--edge)}.tinted{fill:var(--tint);stroke:var(--accent)}.accent{fill:var(--accent)}.wire{fill:none;stroke:var(--edge);stroke-width:2;marker-end:url(#arrow)}
</style><defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="m0 0 8 4-8 4z" fill="var(--edge)"/></marker></defs>`]

  function box(x, y, width, label, detail, { tinted = false, entry = false, file = '', category = '' } = {}) {
    const center = x + width / 2
    const inset = category ? 24 : 0
    const height = (file ? 86 : 66) + inset
    parts.push(`<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="9" class="${tinted ? 'tinted' : ''}"/>`)
    if (category)
      parts.push(`<text x="${x + 14}" y="${y + 21}" class="left category">${category}</text>`)
    parts.push(`<text x="${center}" y="${y + inset + 28}" class="${entry ? 'entry ' : ''}${tinted ? 'accent' : ''}">${label}</text>`)
    if (file)
      parts.push(`<text x="${center}" y="${y + inset + 49}" class="file">${file}</text>`)
    parts.push(`<text x="${center}" y="${y + height - 14}" class="detail">${detail}</text>`)
  }
  function wire(path) {
    parts.push(`<path class="wire" d="${path}"/>`)
  }
  return { parts, box, wire }
}

function renderStandard(zh) {
  const t = (en, cn) => zh ? cn : en
  const title = t('CI and tag workflows', 'CI 与标签工作流')
  const description = t(
    'CI can end after checks, provide downloads, or deploy from a branch. Tags can build downloads or publish releases with optional assets. Release-driven deployment requires the tagged site build and a published stable Release. By default, only the latest stable Release is uploaded.',
    'CI 可以在检查后结束、提供产物下载，或从分支部署。标签可以只构建供下载的产物，也可以发布版本并附带文件。随版本部署需要本次构建的站点和已发布的稳定版，默认只上传最新稳定版。',
  )
  const { parts, box, wire } = diagram(title, description, 666)
  parts.push(`<text x="480" y="23" class="note">${t('Both entries select tasks from .github/xova.json', '两个入口均按 .github/xova.json 选择任务')}</text><g class="ci">`)
  box(10, 42, 414, 'ci.yml', t('PR · branch push · schedule · manual', 'PR · 分支推送 · 定时 · 手动'), { tinted: true, entry: true })
  wire('M217 108v28')
  box(10, 138, 414, t('Run configured checks', '按配置运行代码检查'), t('Checks-only projects finish here', '只做检查的项目在此结束'), { tinted: true, file: 'actions/check' })
  wire('M217 224v38')
  box(10, 264, 414, t('Build artifacts as needed', '按需构建产物'), t('Project files · static site · Worker bundle', '项目文件 · 静态站点 · Worker 包'), { file: 'actions/artifact-build' })
  wire('M217 350v18H103v20')
  wire('M217 368h104v20')
  box(10, 390, 186, t('Download', '下载产物'), t('Actions artifacts', 'Actions 运行页'), { tinted: true })
  box(218, 390, 206, t('Deploy from branch', '分支部署'), t('Configured branch only', '仅限指定的部署分支'), { file: 'deploy.yml' })
  wire('M321 476v118')

  parts.push('</g><g class="tag">')
  box(456, 42, 494, 'tag.yml', t('Tag push', '推送版本标签'), { tinted: true, entry: true })
  wire('M703 108v28')
  box(456, 138, 494, t('Verify the tagged commit', '验证标签对应的提交'), t('When code checks are configured, reuse or run full CI', '配置了代码检查时，复用完整 CI，未命中则补跑'), { file: 'verify.yml' })
  wire('M703 224v18H579v20')
  wire('M703 242h131v20')
  box(456, 264, 246, t('Publish a version', '发布版本'), t('Build assets only if listed', '配置了 Release 附件才先构建'), { file: 'publish.yml' })
  box(718, 264, 232, t('Build the artifact', '构建产物'), t('Downloads or a release site', '可下载文件或随版本交付的站点'), { file: 'actions/artifact-build' })
  wire('M579 350v24')
  box(456, 376, 246, 'GitHub Release', t('Optional npm publication', '可同时发布 npm 包'), { tinted: true })
  wire('M861 350v24')
  box(772, 376, 178, t('Download', '下载产物'), t('Build-only tag run', '仅构建的标签运行'), { tinted: true })
  wire('M745 350v126')
  wire('M579 442v34')
  box(507, 478, 399, t('Deploy stable site', '稳定版部署'), t('Default: upload only the latest stable Release', '默认只上传最新稳定版对应的站点'), { file: 'deploy.yml' })
  wire('M706 564v30')
  parts.push('</g>')
  box(206, 596, 744, t('Site or Worker deployment target', '站点或 Worker 的部署目标'), 'GitHub Pages · Cloudflare Pages · Cloudflare Workers')
  parts.push('</svg>')
  return parts.join('\n')
}

function renderComposition(zh) {
  const t = (en, cn) => zh ? cn : en
  const title = t('Ways to use Xova Actions', '如何接入 Xova Actions')
  const description = t(
    'Use ci.yml and tag.yml for standard pipelines. Compose reusable workflows to control job dependencies and permissions. For a custom runner or extra steps, pass the ctx output from prepare to check or artifact-build.',
    '常规项目使用 ci.yml 和 tag.yml。需要编排 job 依赖与权限时，组合基础工作流。需要自选 runner 或插入步骤时，将 prepare 输出的 ctx 传给 check 或 artifact-build。',
  )
  const { parts } = diagram(title, description, 474)
  parts.push(`<text x="16" y="34" class="left section">${t('Which integration fits your project?', '你的项目适合哪种接入方式？')}</text>`)
  function option(y, label, scope, syntax, lines) {
    parts.push(`<g transform="translate(12 ${y})">
<rect width="936" height="128" rx="10"/>
<path d="M310 16v96" stroke="var(--edge)" opacity=".45"/>
<text x="20" y="35" class="left section">${label}</text>
<text x="20" y="65" class="left detail">${scope}</text>
<text x="20" y="100" class="left file">${syntax}</text>`)
    for (const [index, [entry, use]] of lines.entries()) {
      const baseline = 72 + (index - (lines.length - 1) / 2) * 34
      parts.push(`<text x="334" y="${baseline}" class="left"><tspan font-family="ui-monospace,monospace" font-size="16" fill="var(--ci)">${entry}</tspan><tspan dx="14" class="detail">${use}</tspan></text>`)
    }
    parts.push('</g>')
  }
  option(54, t('Standard workflows', '标准入口'), t('Use the checks and builds in xova.json', '用 xova.json 声明检查和构建命令'), 'jobs.&lt;id&gt;.uses', [
    [
      'ci.yml',
      t('On a PR or push, check the project and build selected artifacts.', 'PR 或推送时运行项目检查，按需构建产物。'),
    ],
    [
      'tag.yml',
      t('On a tag, verify the commit and deliver the configured release.', '推送标签时验证提交，按配置发布版本或交付产物。'),
    ],
  ])
  option(194, t('Reusable workflows', '基础工作流'), t('Set job dependencies and permissions', '自定义发布顺序、矩阵和各 job 的权限'), 'jobs.&lt;id&gt;.uses', [
    [
      'check.yml · artifact.yml',
      t('Run checks or build a downloadable artifact.', '分别运行项目检查、构建可下载的产物。'),
    ],
    [
      'verify.yml',
      t('Reuse full CI for the tagged SHA or run a full check.', '为标签提交复用完整 CI，未命中时补跑全量检查。'),
    ],
    [
      'publish.yml · deploy.yml',
      t('Publish a release or deploy the verified artifact.', '发布版本，或将已验证的产物部署到目标环境。'),
    ],
  ])
  option(334, t('Custom steps', '自定义步骤'), t('Choose a runner or insert a step', '需要指定 runner，或在构建前插入步骤'), 'steps[*].uses', [
    [
      'prepare',
      t('Check out the target SHA first, then read the ctx output.', '先检出目标 SHA，再运行 prepare 取得 ctx。'),
    ],
    [
      'check',
      t('Pass ctx to run the planned full or docs-only check.', '传入 ctx，执行计划选定的全量或文档检查。'),
    ],
    [
      'artifact-build',
      t('Pass ctx to build and return the source SHA and artifact ID.', '传入 ctx，按需构建；成功后返回源码 SHA 和产物 ID。'),
    ],
  ])
  parts.push('</svg>')
  return parts.join('\n')
}

export function prepareWorkflowDiagrams() {
  const directory = new URL('./public/diagrams/', import.meta.url)
  mkdirSync(directory, { recursive: true })
  for (const locale of ['zh-cn', 'en']) {
    writeFileSync(new URL(`workflows-${locale}.svg`, directory), renderStandard(locale === 'zh-cn'))
    writeFileSync(new URL(`workflows-composition-${locale}.svg`, directory), renderComposition(locale === 'zh-cn'))
  }
}
