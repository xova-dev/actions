import type { Project } from './context.ts'
import type { readPrevious } from './previous.ts'
import { execFileSync } from 'node:child_process'
import { matchesGlob } from 'node:path'
import { buildDecision, comparison } from '../artifact-selection.ts'

function checkMode(project: Project, base: string) {
  if (!project.config.checks?.docs.trim() || !project.config.docs.paths.length)
    return { mode: 'full', reason: 'No documentation-only check configured' } as const
  if (!base)
    return { mode: 'full', reason: 'No usable comparison for this check' } as const
  // Keep both sides of a rename. Fall back to full on an oversized comparison.
  try {
    const files = execFileSync('git', [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      base,
      'HEAD',
    ], { encoding: 'utf8' }).split('\0').filter(Boolean)
    if (files.length && files.every(file => !project.paths.includes(file) && project.config.docs.paths.some(pattern => matchesGlob(file, pattern))))
      return { mode: 'docs', reason: 'All changed files match docs.paths' } as const
  }
  catch {
    return { mode: 'full', reason: 'Unable to read changed paths' } as const
  }
  return { mode: 'full', reason: 'Empty diff or changes outside docs.paths' } as const
}

function planCheck(project: Project, base: string) {
  const checks = project.config.checks
  if (!checks)
    throw new Error('A check plan requires configured checks.')
  const selection = checkMode(project, base)
  const full = {
    base: 'full' in checks,
    matrix: Boolean(checks.matrix),
  }
  const selected = selection.mode === 'docs'
    ? { base: true, matrix: false }
    : full
  return { ...selection, selected, full }
}

export function createPlan(project: Project, previous: ReturnType<typeof readPrevious>, task: string, detect: boolean) {
  const pr = project.source.event === 'pull_request'
  const push = project.source.event === 'push'
  const selective = detect && !project.source.ref?.startsWith('refs/tags/')
  const eventBase = selective && (pr || push)
    ? comparison(previous.eventBase, pr)
    : ''
  const deployment = previous.deployment
  const artifactBase = deployment.status === 'confirmed'
    ? comparison(deployment.sha, false)
    : deployment.status === 'unused'
      ? eventBase
      : ''
  const entry = task === 'ci' || task === 'tag'
  const check = task === 'code' || (entry && project.tasks.code)
    ? planCheck(project, eventBase)
    : null
  const build = task === 'artifact' || (entry && project.tasks.build)
    ? buildDecision(project.paths, project.config.artifact['build-paths'], artifactBase)
    : null
  const { publish, assets, deploy } = project.tasks
  return {
    check,
    artifact: build,
    publish,
    assets,
    deploy,
  }
}
