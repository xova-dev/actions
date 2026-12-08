import { copyFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { prepareExamples } from './prepare-examples.mjs'
import { prepareWorkflowDiagrams } from './prepare-workflow-diagrams.mjs'
import { redirects } from './redirects.mjs'

const siteUrl = process.env.NUXT_SITE_URL || 'https://actions.xovajs.com'
const schemaPath = fileURLToPath(new URL('../config/project.schema.json', import.meta.url))
copyFileSync(schemaPath, new URL('./public/project.schema.json', import.meta.url))
prepareWorkflowDiagrams()

export default defineNuxtConfig({
  extends: ['docus'],
  modules: ['@nuxtjs/i18n'],
  site: {
    name: 'Xova Actions',
    url: siteUrl,
  },
  i18n: {
    defaultLocale: 'zh-cn',
    detectBrowserLanguage: false,
    locales: [
      { code: 'zh-cn', language: 'zh-CN', name: '简体中文' },
      { code: 'en', language: 'en', name: 'English' },
    ],
  },
  routeRules: {
    ...redirects,
    '/': { redirect: '/zh-cn' },
    '/raw/**': {
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    },
  },
  docus: {
    assistant: { enabled: false },
  },
  icon: {
    clientBundle: {
      icons: ['vscode-icons:file-type-json', 'vscode-icons:file-type-yaml'],
    },
  },
  mcp: { name: 'Xova Actions' },
  agentDiscovery: {
    skills: { dir: '../skills' },
  },
  llms: {
    domain: siteUrl,
    description: `Guides and configuration examples for checking code, publishing releases and deploying with Xova Actions. [Chinese documentation](${new URL('/zh-cn', siteUrl).href}) is also available.`,
    sections: [
      { title: 'English guides and examples', contentCollection: 'docs_en' },
    ],
  },
  nitro: {
    prerender: { failOnError: true },
    cloudflare: { deployConfig: true },
  },
  fonts: {
    families: [
      { name: 'Inter', provider: 'none' },
    ],
  },
  ogImage: { enabled: false },
  watch: [
    schemaPath,
    ...prepareExamples(),
  ],
})
