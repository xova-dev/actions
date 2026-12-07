import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { prepareExamples } from '../docs/prepare-examples.mjs'
import { prepareWorkflowDiagrams } from '../docs/prepare-workflow-diagrams.mjs'
import { redirects as configuredRedirects } from '../docs/redirects.mjs'
import { root } from './support/helpers.ts'

const redirects = configuredRedirects as Record<string, { redirect: { to: string, statusCode: number } }>

test('both locales embed the shipped project configurations and workflows and retire previous examples', (t) => {
  const contentDir = mkdtempSync(join(tmpdir(), 'xova-example-pages-'))
  t.after(() => rmSync(contentDir, { recursive: true, force: true }))
  for (const locale of ['zh-cn', 'en']) {
    const directory = join(contentDir, locale, 'examples')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, '1.project.md'), '')
  }
  prepareExamples({ contentDir })
  for (const locale of ['zh-cn', 'en']) {
    const directory = join(contentDir, locale, '3.examples')
    const pages = ['1.downloads.md', '2.monorepo.md']
    assert.equal(existsSync(join(contentDir, locale, 'examples/1.project.md')), false)
    assert.deepEqual(readdirSync(directory).sort(), ['.navigation.yml', ...pages])
    for (const page of pages) {
      const name = page.split('.')[1]
      const content = readFileSync(join(directory, page), 'utf8')
      for (const file of ['.github/xova.json', '.github/workflows/ci.yml', '.github/workflows/tag.yml']) {
        const source = readFileSync(join(root, 'examples', name, file), 'utf8')
        assert.ok(content.includes(`[${file}]\n${source}\`\`\``), `${locale}/${name}/${file}`)
      }
    }
  }
})

test('both locales expose the same routes, valid homepage navigation and working section links', () => {
  prepareExamples()
  prepareWorkflowDiagrams()
  const routes = new Map()
  const pairs = [
    ['README.md', 'README.zh-CN.md'],
    ['docs/content/en/index.md', 'docs/content/zh-cn/index.md'],
  ]
  for (const section of [
    '1.start',
    '2.guides',
    '3.examples',
    '4.reference',
    '5.maintenance',
  ]) {
    const directory = (locale: string) => `docs/content/${locale}/${section}`
    const pages = (locale: string) => readdirSync(join(root, directory(locale))).filter(file => file.endsWith('.md')).sort()
    const files = pages('zh-cn')
    assert.ok(files.length > 0)
    assert.deepEqual(pages('en'), files)
    for (const file of files) {
      const slug = file.replace(/^\d+\./, '').replace(/\.md$/, '')
      pairs.push(['en', 'zh-cn'].map((locale) => {
        const path = join(directory(locale), file)
        routes.set(`/${locale}/${section.replace(/^\d+\./, '')}/${slug}`, path)
        return path
      }))
    }
  }
  for (const locale of ['en', 'zh-cn']) {
    const home = readFileSync(join(root, `docs/content/${locale}/index.md`), 'utf8')
    assert.deepEqual([
      ...home.matchAll(/:::u-button\{to="([^"]+)"/g),
    ].map(match => match[1]), [
      `/${locale}/start/adoption`,
      `/${locale}/start/project-workflows`,
    ])
  }
  for (const pair of pairs) {
    const documents = pair.map(path => readFileSync(join(root, path), 'utf8'))
    const blocks = (value: string) => [
      ...value.matchAll(/```[^\n]*\n([\s\S]*?)```/g),
    ].map(match => match[1])
    assert.deepEqual(blocks(documents[0]), blocks(documents[1]), pair.join(' / '))
    for (const [index, document] of documents.entries()) {
      const links = [
        ...document.matchAll(/\[[^\]]+\]\(([^)]+)\)/g),
        ...document.matchAll(/\bto="([^"]+)"/g),
      ]
      for (const [, link] of links) {
        const [href, fragment] = link.split('#')
        const target = href.startsWith('https://actions.xovajs.com/')
          ? new URL(href).pathname
          : href
        const repository = 'https://github.com/xova-dev/actions/blob/main/'
        let path
        if (target.startsWith(repository))
          path = join(root, target.slice(repository.length))
        else if (/^https?:/.test(target))
          continue
        // Docus generates the agent indexes at build time.
        else if (['/llms.txt', '/llms-full.txt', '/.well-known/skills/index.json'].includes(target))
          continue
        else if (target === '/project.schema.json')
          path = join(root, 'config/project.schema.json')
        else if (target.startsWith('/diagrams/'))
          path = join(root, 'docs/public', target)
        else if (target.startsWith('/'))
          path = routes.get(target) && join(root, routes.get(target))
        else path = resolve(root, dirname(pair[index]), target)
        assert.ok(path, `${pair[index]}: missing route ${target}`)
        assert.ok(existsSync(path), `${pair[index]}: missing ${target}`)
        if (!fragment)
          continue
        const headings = [
          ...readFileSync(path, 'utf8').matchAll(/^#+ (.+)$/gm),
        ]
          .map(item => item[1].toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-'))
        assert.ok(headings.includes(fragment), `${pair[index]}: missing anchor ${fragment}`)
      }
    }
  }
})

test('previous guide URLs redirect within each locale and preserve bookmarked sections', () => {
  for (const [locale, anchors] of [
    [
      'en',
      [
        'next-steps',
        'checks-and-builds',
        'dependency-caches',
        'receipt-fields',
      ],
    ],
    [
      'zh-cn',
      ['下一步', '检查与构建', '依赖缓存', '回执字段'],
    ],
  ] satisfies [string, string[]][]) {
    for (const [index, [old, file]] of [
      ['adoption', '1.start/1.adoption.md'],
      ['project-workflows', '1.start/2.project-workflows.md'],
      ['architecture', '4.reference/2.workflows.md'],
      ['publication-results', '4.reference/3.publication-results.md'],
    ].entries()) {
      const to = `/${locale}/${file.replaceAll(/\b\d+\./g, '').replace(/\.md$/, '')}`
      const from = `/${locale}/guides/${old}`
      assert.deepEqual(redirects[from].redirect, { to, statusCode: 301 })
      assert.equal(redirects[`/raw${from}.md`].redirect.to, `/raw${to}.md`)
      const page = readFileSync(join(root, 'docs/content', locale, file), 'utf8')
      const headings = [
        ...page.matchAll(/^#+ (.+)$/gm),
      ].map(match => match[1].toLowerCase().replaceAll(' ', '-'))
      assert.ok(headings.includes(anchors[index]), `${from}#${anchors[index]}`)
    }
  }
})
