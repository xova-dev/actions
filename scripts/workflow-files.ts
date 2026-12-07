import { globSync } from 'node:fs'

export function workflowFiles(cwd: string) {
  return globSync([
    '.github/workflows/*.{yml,yaml}',
    'examples/*/.github/workflows/*.{yml,yaml}',
    'test/fixtures/*/*.{yml,yaml}',
  ], { cwd })
}
