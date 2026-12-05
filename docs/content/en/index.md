---
title: Xova Actions documentation
description: Set up continuous integration, package publishing and documentation delivery for a GitHub repository.
---

::u-page-hero
#title
Xova Actions

#description
Check code, publish packages and deploy documentation on GitHub Actions with one project configuration.

#links
:::u-button{to="/en/guides/adoption" size="xl"}
Adopt the workflows
:::
:::u-button{to="/en/guides/project-workflows" color="neutral" variant="outline" size="xl"}
Configuration reference
:::
::

::u-container{class="pb-16"}
:::card-group
::card{title="Run CI" icon="i-lucide-git-pull-request" to="/en/examples/project"}
Check code and build a documentation artifact from the same commit.
::
::card{title="Publish an npm package" icon="i-lucide-package" to="/en/examples/npm-package"}
Test a candidate tarball and publish those same bytes to npm.
::
::card{title="Ship Release assets" icon="i-lucide-tag" to="/en/examples/release-assets"}
Attach a verified ZIP and its checksum to a GitHub Release.
::
::card{title="Deploy documentation" icon="i-lucide-book-open" to="/en/examples/docs-only"}
Build a standalone site and pass the artifact to the deployment workflow.
::
:::

Agents can query guides and examples via `/mcp` or read these resources directly.

- :u-link[Documentation index]{to="/llms.txt" external}
- :u-link[Full documentation]{to="/llms-full.txt" external}
- :u-link[Configuration schema]{to="/project.schema.json" external}
- :u-link[Release Skill]{to="/.well-known/skills/index.json" external}
::
