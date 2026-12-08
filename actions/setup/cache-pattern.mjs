import process from 'node:process'

// Both hashFiles and actions/cache interpret their paths as GitHub glob patterns.
export function literalPattern(path) {
  const pattern = process.platform === 'win32'
    ? path.replaceAll('\\', '/')
    : path
  return pattern.replace(/[\\[*?]/g, char => char === '\\'
    ? '\\\\'
    : `[${char}]`)
}
