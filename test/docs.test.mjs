import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { prepareExamples } from '../docs/prepare-examples.mjs'
import { prepareWorkflowDiagrams } from '../docs/prepare-workflow-diagrams.mjs'
import { root } from './helpers.mjs'

test('regenerating examples removes deleted and renumbered pages in both locales', t => {
  const contentDir = mkdtempSync(join(tmpdir(), 'xova-example-pages-'))
  t.after(() => rmSync(contentDir, { recursive: true, force: true }))
  const [project, matrix, rsp] = ['project', 'matrix', 'rsp'].map(slug => ({
    slug,
    en: { title: `English ${slug}`, description: '', setup: '' },
    'zh-cn': { title: `中文 ${slug}`, description: '', setup: '' },
  }))
  function checkPages(catalog, names) {
    prepareExamples({ catalog, contentDir })
    for (const locale of ['zh-cn', 'en']) {
      const directory = join(contentDir, locale, 'examples')
      assert.deepEqual(readdirSync(directory).sort(), ['.navigation.yml', ...names])
      for (const [index, name] of names.entries())
        assert.ok(readFileSync(join(directory, name), 'utf8').includes(`title: ${catalog[index][locale].title}\n`))
    }
  }
  checkPages([project, matrix, rsp], ['1.project.md', '2.matrix.md', '3.rsp.md'])
  checkPages([matrix, rsp], ['1.matrix.md', '2.rsp.md'])
  checkPages([rsp, matrix], ['1.rsp.md', '2.matrix.md'])
  checkPages([], [])
})

test('bilingual guides and examples keep identical code blocks and navigable local links', () => {
  prepareExamples()
  prepareWorkflowDiagrams()
  const routes = new Map()
  const pairs = [['README.md', 'README.zh-CN.md']]
  for (const section of ['guides', 'examples', 'maintenance']) {
    const directory = locale => `docs/content/${locale}/${section}`
    const pages = locale => readdirSync(join(root, directory(locale))).filter(file => file.endsWith('.md')).sort()
    const files = pages('zh-cn')
    assert.ok(files.length > 0)
    assert.deepEqual(pages('en'), files)
    for (const file of files) {
      const slug = file.replace(/^\d+\./, '').replace(/\.md$/, '')
      pairs.push(['en', 'zh-cn'].map(locale => {
        const path = join(directory(locale), file)
        routes.set(`/${locale}/${section}/${slug}`, path)
        return path
      }))
    }
  }
  for (const pair of pairs) {
    const documents = pair.map(path => readFileSync(join(root, path), 'utf8'))
    const blocks = value => [...value.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(match => match[1])
    assert.deepEqual(blocks(documents[0]), blocks(documents[1]), pair.join(' / '))
    for (const [index, document] of documents.entries()) {
      for (const match of document.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const [href, fragment] = match[1].split('#')
        const target = href.startsWith('https://actions.xovajs.com/') ? new URL(href).pathname : href
        const repository = 'https://github.com/xova-dev/actions/blob/main/'
        let path
        if (target.startsWith(repository)) path = join(root, target.slice(repository.length))
        else if (/^https?:/.test(target)) continue
        else if (target.startsWith('/diagrams/')) path = join(root, 'docs/public', target)
        else if (target.startsWith('/')) path = routes.get(target) && join(root, routes.get(target))
        else path = resolve(root, dirname(pair[index]), target)
        assert.ok(path, pair[index] + ': missing route ' + target)
        assert.ok(existsSync(path), pair[index] + ': missing ' + target)
        if (!fragment) continue
        const headings = [...readFileSync(path, 'utf8').matchAll(/^#+ (.+)$/gm)]
          .map(item => item[1].toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-'))
        assert.ok(headings.includes(fragment), pair[index] + ': missing anchor ' + fragment)
      }
    }
  }
})
