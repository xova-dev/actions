<script setup lang="ts">
import type { FooterColumn } from '#ui/types'

const { locale } = useDocusI18n()
const { github } = useAppConfig()
const toast = useToast()

function label(zh: string, en: string) {
  return locale.value === 'zh-cn' ? zh : en
}

const page = (path: string) => `/${locale.value}/${path}`

async function copyMcpAddress() {
  const address = new URL('/mcp', window.location.origin).href
  try {
    await navigator.clipboard.writeText(address)
    toast.add({ title: label('已复制 MCP 地址', 'MCP URL copied') })
  }
  catch {
    toast.add({ title: label('请手动复制 MCP 地址', 'Copy the MCP URL manually'), description: address })
  }
}

const columns = computed<FooterColumn[]>(() => [
  {
    label: label('文档', 'Documentation'),
    children: [
      { label: label('接入指南', 'Adoption guide'), to: page('start/adoption') },
      { label: label('项目配置参考', 'Project configuration'), to: page('reference/project-config') },
      { label: label('工作流接口', 'Workflow interfaces'), to: page('reference/workflows') },
    ],
  },
  {
    label: label('AI 资源', 'AI resources'),
    children: [
      { label: label('复制 MCP 地址', 'Copy MCP URL'), onClick: copyMcpAddress },
      { label: label('文档索引 · llms.txt', 'Index · llms.txt'), to: '/llms.txt', external: true },
      { label: label('完整文档 · llms-full.txt', 'Full docs · llms-full.txt'), to: '/llms-full.txt', external: true },
      { label: label('发布 Skill', 'Release skill'), to: '/.well-known/skills/index.json', external: true },
    ],
  },
  {
    label: label('项目', 'Project'),
    children: [
      ...(github ? [
        { label: label('GitHub 仓库', 'GitHub repository'), to: github.url },
        { label: label('问题反馈', 'Report an issue'), to: `${github.url}/issues` },
      ] : []),
      { label: label('配置 Schema', 'Configuration schema'), to: '/project.schema.json', external: true },
    ],
  },
])
</script>

<template>
  <UContainer class="border-t border-default py-10 sm:py-12">
    <UFooterColumns
      :aria-label="label('文档与项目资源', 'Documentation and project resources')"
      :columns="columns"
      :ui="{ center: 'sm:grid sm:grid-cols-3 sm:grid-flow-row', list: 'mt-4 space-y-3' }"
    >
      <template #left>
        <img src="/xova-actions-wordmark.svg" alt="Xova Actions" width="147" height="24" class="scheme-light dark:scheme-dark">
        <p class="mt-3 text-sm text-muted">
          {{ label('面向 GitHub 仓库的 CI、发布与文档部署工作流。', 'CI, release and docs deployment workflows for GitHub repositories.') }}
        </p>
      </template>
    </UFooterColumns>
  </UContainer>
</template>
