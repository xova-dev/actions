export default defineAppConfig({
  ui: {
    colors: { primary: 'indigo' },
  },
  header: {
    logo: {
      light: '/xova-actions.svg',
      dark: '/xova-actions.svg',
      display: 'wordmark',
      wordmark: {
        light: '/xova-actions-wordmark.svg',
        dark: '/xova-actions-wordmark.svg',
      },
      alt: 'Xova Actions',
      favicon: '/xova-actions.svg',
    },
  },
  github: {
    url: 'https://github.com/xova-dev/actions',
    branch: 'main',
    rootDir: 'docs',
  },
})
