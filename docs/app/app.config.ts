export default defineAppConfig({
  ui: {
    colors: { primary: 'indigo' },
  },
  header: {
    logo: {
      light: '/xova.svg',
      dark: '/xova.svg',
      display: 'wordmark',
      wordmark: {
        light: '/xova-wordmark.svg',
        dark: '/xova-wordmark.svg',
      },
      alt: 'Xova',
      favicon: '/xova.svg',
    },
  },
  github: {
    url: 'https://github.com/xova-dev/actions',
    branch: 'main',
    rootDir: 'docs',
  },
})
