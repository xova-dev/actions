import { mkdirSync, writeFileSync } from 'node:fs'

// Each row uses the same five columns. Node IDs also identify connection ports.
const rows = [
  [
    '触发',
    'Triggers',
    '事件入口',
    'Events',
    [
      [
        'pr',
        1,
        '拉取请求',
        'Pull request',
        'pull_request',
      ],
      [
        'push',
        1,
        '分支推送',
        'Branch push',
        'push',
      ],
      [
        'tag',
        1,
        '版本标签',
        'Version tag',
        'push · tags',
      ],
      [
        'schedule',
        1,
        '定时',
        'Scheduled',
        'schedule',
      ],
      [
        'manual',
        1,
        '手动',
        'Manual',
        'workflow_dispatch',
      ],
    ],
  ],
  [
    '检查',
    'Checks',
    '复用或执行',
    'Reuse or run',
    [
      [
        'reuse',
        2,
        '复用完整 CI',
        'Reuse full CI',
        'check-ci.yml',
      ],
      [
        'code',
        3,
        '执行项目检查',
        'Run project checks',
        'check.yml · code',
      ],
    ],
  ],
  [
    '构建',
    'Build',
    '可选',
    'Optional',
    [
      [
        'files',
        2,
        '构建项目文件',
        'Build project files',
        'kind: release-assets',
      ],
      [
        'site',
        3,
        '构建网站或 Worker',
        'Build a site or Worker',
        'kind: static / bundle',
      ],
    ],
  ],
  [
    '产物',
    'Artifacts',
    '可下载测试',
    'Download and test',
    [
      [
        'download',
        2,
        '项目文件',
        'Project files',
        'APK · ZIP',
      ],
      [
        'payload',
        3,
        '网站或 Worker 产物',
        'Site or Worker artifact',
        'static / bundle',
      ],
    ],
  ],
  [
    '交付',
    'Delivery',
    '可选 · 独立调用',
    'Optional',
    [
      [
        'publish',
        2,
        '发布版本',
        'Publish a version',
        'publish.yml',
      ],
      [
        'deploy',
        3,
        '部署环境',
        'Deploy to an environment',
        'deploy.yml',
      ],
    ],
  ],
  [
    '目标',
    'Targets',
    '按交付动作展开',
    'Delivery targets',
    [
      [
        'npm',
        1,
        'npm',
        'npm',
        '可选',
        'Optional',
      ],
      [
        'release',
        1,
        'GitHub Release',
        'GitHub Release',
        '启用时须等 npm 成功',
        'If used, npm must pass',
      ],
      [
        'pages',
        1,
        'GitHub Pages',
        'GitHub Pages',
      ],
      [
        'cfpages',
        1,
        'Cloudflare Pages',
        'Cloudflare Pages',
      ],
      [
        'worker',
        1,
        'Cloudflare Workers',
        'Cloudflare Workers',
      ],
    ],
  ],
]

function render(zh) {
  const nodes = new Map()
  const parts = []
  const title = zh ? 'Xova Actions 工作流架构' : 'Xova Actions workflow architecture'
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1180 928" role="img" aria-labelledby="title"><title id="title">${title}</title>`, `<style>
    :root{color-scheme:light dark}
    @media(prefers-color-scheme:light){:root{--bg:#fff;--fg:#25253a;--surface:#f4f4ff;--border:#afafce;--line:#676789;--accent:#4f46bd}}
    @media(prefers-color-scheme:dark){:root{--bg:#17171c;--fg:#ededfa;--surface:#252539;--border:#666684;--line:#a5a5c7;--accent:#b7b1ff}}
    text{font-family:system-ui,sans-serif;fill:var(--fg);font-size:18px}.small{font-size:14px;fill:var(--line)}.heading{font-weight:650}.band{fill:var(--bg);stroke:var(--border);stroke-dasharray:6 5}.card{fill:var(--surface);stroke:var(--border);stroke-width:1.6}.delivery{stroke:var(--accent)}
  </style><rect width="1180" height="928" rx="16" fill="var(--bg)"/>`)
  function text(x, y, label, cls = '', anchor = 'start') {
    parts.push(`<text x="${x}" y="${y}" class="${cls}" text-anchor="${anchor}">${label}</text>`)
  }
  text(30, 43, title, 'heading')
  for (const [index, [cn, en, cnSub, enSub, cards]] of rows.entries()) {
    const y = 66 + index * 148
    parts.push(`<rect class="band" x="30" y="${y}" width="1120" height="92" rx="10"/>`)
    text(50, y + 40, zh ? cn : en, 'heading')
    text(50, y + 64, zh ? cnSub : enSub, 'small')
    let x = 216
    for (const [id, span, cnName, enName, cnDetail, enDetail = cnDetail] of cards) {
      const detail = zh ? cnDetail : enDetail
      const width = span * 184 - 12
      const cx = x + width / 2
      nodes.set(id, {
        x: cx,
        left: x,
        top: y + 12,
        bottom: y + 80,
      })
      parts.push(`<rect class="card${index >= 4
        ? ' delivery'
        : ''}" x="${x}" y="${y + 12}" width="${width}" height="68" rx="7"/>`)
      text(cx, y + (detail ? 41 : 53), zh ? cnName : enName, 'heading', 'middle')
      if (detail)
        text(cx, y + 63, detail, 'small', 'middle')
      x += span * 184
    }
  }
  function line(d, color, dashed = false) {
    parts.push(`<path d="${d}" fill="none" stroke="var(--${color})" stroke-width="2.5" stroke-linejoin="round"${dashed ? ' stroke-dasharray="7 6"' : ''}/>`)
  }
  function arrow(x, y, color, right = false) {
    const points = right
      ? `${x},${y} ${x - 9},${y - 5} ${x - 9},${y + 5}`
      : `${x},${y} ${x - 5},${y - 9} ${x + 5},${y - 9}`
    parts.push(`<polygon points="${points}" fill="var(--${color})"/>`)
  }
  // Fan in above the centre stem and fan out below it. A single pair stays vertical.
  function connect(sources, targets, color = 'line') {
    const from = sources.map(id => nodes.get(id))
    const to = targets.map(id => nodes.get(id))
    const upper = from[0].bottom + 24
    const lower = to[0].top - 24
    const center = (to[0].x + to.at(-1).x) / 2
    for (const n of from) line(`M${n.x} ${n.bottom}V${upper}`, color)
    line(`M${from[0].x} ${upper}H${from.at(-1).x} M${center} ${upper}V${lower} M${to[0].x} ${lower}H${to.at(-1).x}`, color)
    for (const n of to) {
      line(`M${n.x} ${lower}V${n.top}`, color)
      arrow(n.x, n.top, color)
    }
  }
  connect([
    'pr',
    'push',
    'tag',
    'schedule',
    'manual',
  ], ['reuse', 'code'])
  connect(['reuse', 'code'], ['files', 'site'])
  connect(['files'], ['download'])
  connect(['site'], ['payload'])
  connect(['download'], ['publish'], 'accent')
  connect(['payload'], ['deploy'], 'accent')
  connect(['publish'], ['npm', 'release'], 'accent')
  connect(['deploy'], ['pages', 'cfpages', 'worker'], 'accent')
  text(nodes.get('download').x + 12, nodes.get('publish').top - 32, zh ? '版本附件' : 'Release assets', 'small')
  text(nodes.get('payload').x + 12, nodes.get('deploy').top - 32, zh ? '部署产物' : 'Deployment artifact', 'small')
  const check = nodes.get('reuse')
  const publish = nodes.get('publish')
  const y = check.bottom + 24
  const port = publish.top + 34
  line(`M${check.x} ${y}H190V${port}H${publish.left}`, 'accent', true)
  arrow(publish.left, port, 'accent', true)
  text(200, y + 18, zh ? '标签 · 无预构建附件' : 'Tag · no prebuilt assets', 'small')
  return `${parts.join('\n')}\n</svg>\n`
}

export function prepareWorkflowDiagrams() {
  const directory = new URL('./public/diagrams/', import.meta.url)
  mkdirSync(directory, { recursive: true })
  for (const locale of ['zh-cn', 'en'])
    writeFileSync(new URL(`workflows-${locale}.svg`, directory), render(locale === 'zh-cn'))
}
