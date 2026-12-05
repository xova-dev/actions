// Both hashFiles and actions/cache interpret their paths as GitHub glob patterns.
export function literalPattern(path) {
  return path.replace(/[\\[*?]/g, char => char === '\\'
    ? '\\\\'
    : `[${char}]`)
}
