import assert from 'node:assert/strict'

// Evaluate the subset of Actions expressions used by the repository's tracked YAML.
export function evaluateExpression(value, context) {
  const expression = value.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
  const js = expression.replace(/'[^']*'|"[^"]*"|\.([a-z_][\w-]*)/gi, (match, key) => key
    ? `["${key}"]`
    : match)
  const scope = {
    fromJSON: JSON.parse,
    toJSON: JSON.stringify,
    format: (text, ...args) => text.replace(/\{(\d+)\}/g, (_, index) => args[index]),
    ...context,
  }
  // eslint-disable-next-line no-new-func -- Execute the expression read from the workflow under test.
  return new Function(...Object.keys(scope), `return (${js})`)(...Object.values(scope))
}

export function interpolate(value, context) {
  return String(value).replace(/\$\{\{([\s\S]+?)\}\}/g, (_, expression) => {
    const result = evaluateExpression(expression, context)
    assert.notEqual(result, undefined, `Unresolved workflow expression: ${expression.trim()}`)
    return String(result)
  })
}

export function resolveFields(fields, context) {
  return Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [
    key,
    interpolate(value, context),
  ]))
}
