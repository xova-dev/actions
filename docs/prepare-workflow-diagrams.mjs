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
  box(10, 138, 414, t('Run configured checks', '按配置运行代码检查'), t('Checks-only projects finish here', '只做检查的项目在此结束'), { tinted: true, file: 'check.yml' })
  wire('M217 224v38')
  box(10, 264, 414, t('Build artifacts as needed', '按需构建产物'), t('Project files · static site · Worker bundle', '项目文件 · 静态站点 · Worker 包'), { file: 'check.yml' })
  wire('M217 350v18H103v20')
  wire('M217 368h104v20')
  box(10, 390, 186, t('Download', '下载产物'), t('Actions artifacts', 'Actions 运行页'), { tinted: true })
  box(218, 390, 206, t('Deploy from branch', '分支部署'), t('Configured branch only', '仅限指定的部署分支'), { file: 'deploy.yml' })
  wire('M321 476v118')

  parts.push('</g><g class="tag">')
  box(456, 42, 494, 'tag.yml', t('Tag push', '推送版本标签'), { tinted: true, entry: true })
  wire('M703 108v28')
  box(456, 138, 494, t('Verify the tagged commit', '验证标签对应的提交'), t('When code checks are configured, reuse or run full CI', '配置了代码检查时，复用完整 CI，未命中则补跑'), { file: 'check-ci.yml' })
  wire('M703 224v18H579v20')
  wire('M703 242h131v20')
  box(456, 264, 246, t('Publish a version', '发布版本'), t('Build assets only if listed', '配置了 Release 附件才先构建'), { file: 'publish.yml' })
  box(718, 264, 232, t('Build the artifact', '构建产物'), t('Downloads or a release site', '可下载文件或随版本交付的站点'), { file: 'check.yml' })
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
    'Call a standard workflow, assemble jobs from reusable workflows, or use composite actions in your own steps. Toolkit CI combines all three on pull requests and pushes to main.',
    '消费项目可调用标准入口、用基础工作流编排 job，或在自定义步骤中调用公共 action。Toolkit CI 在 PR 和 main 推送时组合使用这三种方式。',
  )
  const { parts, box, wire } = diagram(title, description, 596)
  parts.push(`<text x="10" y="31" class="left section">${t('Where does your project need control?', '项目需要定制哪一层？')}</text>`)
  function option(x, label, syntax, scope, ...interfaces) {
    const center = x + 151
    parts.push(`<rect x="${x}" y="52" width="302" height="176" rx="9"/><text x="${center}" y="85">${label}</text><text x="${center}" y="112" class="file">${syntax}</text><text x="${center}" y="145" class="detail">${scope}</text>`)
    for (const [index, item] of interfaces.entries())
      parts.push(`<text x="${center}" y="${184 + 22 * index}" class="file">${item}</text>`)
  }
  const standard = t('Standard workflow', '标准入口')
  const reusable = t('Reusable workflow', '基础工作流')
  const custom = t('Custom steps', '自定义步骤')
  option(10, standard, 'jobs.&lt;id&gt;.uses', t('Choose events, permissions and config', '配置事件、权限和 xova.json'), 'ci.yml · tag.yml')
  option(329, reusable, 'jobs.&lt;id&gt;.uses', t('Choose job dependencies and permissions', '安排矩阵、job 依赖和授权'), 'check.yml · check-ci.yml', 'publish.yml · deploy.yml')
  option(648, custom, 'steps[*].uses', t('Choose the runner and step order', '选择 runner，安排步骤顺序'), 'setup · artifact-pack', 'artifact-restore')

  parts.push(`<text x="10" y="288" class="left section">${t('How Toolkit CI combines them', 'Toolkit CI 如何组合这三层')}</text><text x="10" y="316" class="left note">${t('On pull requests and pushes to main, the example checks gate the standard CI run.', 'PR 和 main 推送先验证示例配置及其产物，再对项目本身运行标准 CI。')}</text>`)
  box(10, 350, 248, t('Check example code', '检查示例代码'), 'source-sha', { category: reusable, file: 'check.yml · code' })
  box(10, 474, 248, t('Build example docs', '构建示例文档'), 'source-sha · artifact-id', { category: reusable, file: 'check.yml · artifact' })
  wire('M258 405h50v46h46')
  wire('M258 529h50v-46h46')
  box(356, 412, 300, t('Verify the build', '验证示例产物'), t('Check both SHAs and restored files', '核对两份 SHA 和还原后的文件'), { category: custom, file: 'verify · artifact-restore' })
  wire('M656 467h65')
  box(723, 412, 227, t('Run project CI', '运行项目 CI'), '.github/xova.json', { category: standard, file: 'ci.yml' })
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
