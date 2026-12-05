import antfu from '@antfu/eslint-config'

export default antfu({
  typescript: true,
  vue: false,
  pnpm: true,
  ignores: ['examples/**/_site/**', 'config/project.schema.json'],
  test: {
    overrides: { 'test/no-import-node-test': 'off' },
  },
}, {
  // Docus uses #title, #description and #links as named slots on the homepages.
  files: ['docs/content/{en,zh-cn}/index.md'],
  rules: { 'markdown/no-missing-atx-heading-space': 'off' },
}, {
  files: ['lib/**/*.mjs', 'actions/**/*.mjs', 'scripts/**/*.mjs'],
  rules: { 'no-console': 'off' },
}, {
  // Actions and their integration tests load the checked-in runtime bundles.
  files: ['lib/**/*.mjs', 'test/**/*.mjs'],
  rules: { 'antfu/no-import-dist': 'off' },
}, {
  // These tests assert literal GitHub Actions expressions or pass release-it a tag template.
  files: ['test/{check,checked-ci,consumers,deploy-preview,release-it-preset}.test.mjs'],
  rules: { 'no-template-curly-in-string': 'off' },
})
