import { globSync } from 'node:fs'

export function workflowFiles(cwd) {
  return globSync([
    '.github/workflows/*.{yml,yaml}',
    'examples/*/.github/workflows/*.{yml,yaml}',
    'test/fixtures/*/*.{yml,yaml}',
  ], { cwd })
}
