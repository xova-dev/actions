import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { parse } from 'yaml'
import { workflowFiles } from './workflow-files.ts'

const files = workflowFiles(process.cwd())
const localExamples = [
  ...new Set(files.filter(file => file.startsWith('examples/')
    && readFileSync(file, 'utf8').includes('./.github/workflows/')).map(dirname)),
]

function actionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory())
      return actionFiles(path)
    return entry.isFile() && /^action\.ya?ml$/.test(entry.name)
      ? [path]
      : []
  })
}

function runCheck(tool: string, args: string[], cwd?: string, input?: string) {
  const result = spawnSync(tool, args, {
    cwd,
    input,
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  if (result.error)
    console.error(result.error.message)
  if (result.status !== 0 && !process.exitCode)
    process.exitCode = result.status ?? 1
  return result.status === 0
}

// actionlint 1.7.12 predates same-commit references; tests check their contracts.
runCheck('actionlint', [
  '-color',
  '-ignore',
  'specifying action "\\$/actions/[a-z-]+" in invalid format because ref is missing',
  ...files.filter(file => !localExamples.some(directory => file.startsWith(`${directory}/`))),
])
const metadata = actionFiles('actions')
if (runCheck('action-validator', metadata)) {
  for (const file of metadata) {
    const { runs } = parse(readFileSync(file, 'utf8'))
    for (const step of runs.steps ?? []) {
      if (step.shell === 'bash' && step.run && !runCheck('shellcheck', ['--shell=bash', '-'], undefined, step.run))
        console.error(`Composite Bash step: ${file} (${step.name ?? step.id})`)
    }
  }
}
// Local workflow calls resolve in the consumer layout, not this toolkit's root.
for (const directory of localExamples) {
  const temporary = mkdtempSync(join(tmpdir(), 'xova-lint-'))
  try {
    const initialized = spawnSync('git', ['init', '-q', temporary], { encoding: 'utf8' })
    if (initialized.status !== 0)
      throw new Error('Could not initialize the consumer lint layout.')
    const workflows = join(temporary, '.github/workflows')
    mkdirSync(workflows, { recursive: true })
    const names = readdirSync(directory).filter(name => /\.ya?ml$/.test(name))
    for (const name of names) cpSync(join(directory, name), join(workflows, name))
    if (!runCheck('actionlint', names.map(name => join('.github/workflows', name)), temporary))
      console.error(`Consumer workflow example: ${directory}`)
  }
  finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}
