import { mkdirSync, writeFileSync } from 'node:fs'
import { renderMermaidSVG } from 'beautiful-mermaid'

const labels = {
  'zh-cn': {
    release: '发布', ci: '项目 CI', tag: '版本标签', task: '运行 CI 任务', check: '检查代码',
    build: '构建产物', verify: '验证发布提交', verification: 'check-ci.yml 或项目检查',
    publish: '发布版本', deploy: '部署产物',
  },
  en: {
    release: 'Release', ci: 'Project CI', tag: 'Version tag', task: 'Run CI tasks', check: 'Check code',
    build: 'Build artifact', verify: 'Verify release commit', verification: 'check-ci.yml or project checks',
    publish: 'Publish release', deploy: 'Deploy artifact',
  },
}

export function prepareWorkflowDiagrams() {
  const directory = new URL('./public/diagrams/', import.meta.url)
  mkdirSync(directory, { recursive: true })
  for (const [locale, t] of Object.entries(labels)) {
    const diagram = `flowchart TB
      subgraph ci [CI]
        trigger(["${t.ci}"]) --> task("${t.task}<br/>check.yml")
        task --> check("${t.check}<br/>task: code")
        task --> build("${t.build}<br/>task: artifact")
      end
      subgraph release [${t.release}]
        tag(["${t.tag}"]) --> verify("${t.verify}<br/>${t.verification}")
        verify --> publish("${t.publish}<br/>publish.yml")
      end
      build -.-> deploy("${t.deploy}<br/>deploy.yml")
      publish -.-> deploy
      classDef shared fill:var(--accent),stroke:var(--accent),color:var(--bg)
      class deploy shared`
    const svg = renderMermaidSVG(diagram, {
      bg: 'light-dark(#ffffff, #17171c)',
      fg: 'light-dark(#25253a, #ededfa)',
      surface: 'light-dark(#f4f4ff, #252539)',
      border: 'light-dark(#afafce, #666684)',
      line: 'light-dark(#676789, #a5a5c7)',
      accent: 'light-dark(#4f46bd, #b7b1ff)',
      padding: 10,
      nodeSpacing: 16,
      layerSpacing: 28,
      transparent: true,
    })
    // Use local system fonts and follow the embedding page's color scheme.
    const themed = svg.replace(/@import url\('[^']+'\);/g, '').replace('<style>', '<style>:root { color-scheme: light dark; }')
    writeFileSync(new URL(`workflows-${locale}.svg`, directory), themed)
  }
}
