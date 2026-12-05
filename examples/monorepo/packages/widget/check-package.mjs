import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

const cwd = mkdtempSync(join(tmpdir(), 'xova-package-consumer-'))
try {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true }))
  execFileSync('npm', [
    'install',
    process.env.TARBALL,
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ], { cwd, stdio: 'inherit' })
  const value = execFileSync(process.execPath, ['--input-type=module', '-e', 'import { widget } from \'@example/widget\'; console.log(widget())'], { cwd, encoding: 'utf8' })
  assert.equal(value.trim(), 'widget-42')
}
finally {
  rmSync(cwd, { recursive: true, force: true })
}
