---
title: Xova Actions 文档
description: 为 GitHub 仓库接入持续集成、软件包发布和文档部署。
---

::u-page-hero
#title
Xova Actions

#description
从一份项目配置开始，在 GitHub Actions 上检查代码、发布软件包和部署文档。

#links
:::u-button{to="/zh-cn/guides/adoption" size="xl"}
接入工作流
:::
:::u-button{to="/zh-cn/guides/project-workflows" color="neutral" variant="outline" size="xl"}
查阅配置
:::
::

::u-container{class="pb-16"}
:::card-group
::card{title="运行 CI" icon="i-lucide-git-pull-request" to="/zh-cn/examples/project"}
在同一提交上检查代码、构建文档并保存产物。
::
::card{title="发布 npm 包" icon="i-lucide-package" to="/zh-cn/examples/npm-package"}
测试候选 tarball，再将同一文件发布到 npm。
::
::card{title="交付 Release 附件" icon="i-lucide-tag" to="/zh-cn/examples/release-assets"}
将经过校验的 ZIP 和校验和附加到 GitHub Release。
::
::card{title="部署文档站" icon="i-lucide-book-open" to="/zh-cn/examples/docs-only"}
构建独立站点，将产物交给部署工作流。
::
:::

智能体可通过 `/mcp` 查询指南和样例，也可直接读取以下资源。

- :u-link[文档索引]{to="/llms.txt" external}
- :u-link[完整文档]{to="/llms-full.txt" external}
- :u-link[配置 Schema]{to="/project.schema.json" external}
- :u-link[发布 Skill]{to="/.well-known/skills/index.json" external}
::
