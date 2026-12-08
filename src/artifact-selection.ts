import { git } from './git.ts'

export function comparison(base: string, pr: boolean) {
  if (!/^[\da-f]{40}$/.test(base) || /^0+$/.test(base))
    return ''
  try {
    const commit = git('rev-parse', '--verify', '--quiet', `${base}^{commit}`)
    return pr
      ? git('merge-base', commit, 'HEAD')
      : commit
  }
  catch (error) {
    if ((error as { status?: number }).status === 1)
      return ''
    throw error
  }
}

export function buildDecision(paths: string[], patterns: string[] | undefined, base: string) {
  if (!patterns?.length || !base)
    return { required: true, reason: 'No selective paths or usable baseline' }
  try {
    git('diff', '--quiet', '--no-ext-diff', '--no-renames', base, 'HEAD', '--', ...paths.map(path => `:(top,literal)${path}`), ...patterns.map(path => `:(top,glob)${path}`))
    return { required: false, reason: 'No configured build input changed' }
  }
  catch (error) {
    if ((error as { status?: number }).status !== 1)
      throw error
    return { required: true, reason: 'A configured build input changed' }
  }
}
