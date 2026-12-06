// Keep incoming page and raw Markdown links when a guide moves to a new section.
export const redirects = {}
for (const locale of ['en', 'zh-cn']) {
  for (const [oldGuide, destination] of Object.entries({
    'adoption': 'start/adoption',
    'project-workflows': 'start/project-workflows',
    'architecture': 'reference/workflows',
    'publication-results': 'reference/publication-results',
  })) {
    const from = `/${locale}/guides/${oldGuide}`
    const to = `/${locale}/${destination}`
    redirects[from] = {
      prerender: false,
      redirect: { to, statusCode: 301 },
    }
    redirects[`/raw${from}.md`] = {
      redirect: { to: `/raw${to}.md`, statusCode: 301 },
    }
  }
}
