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
:::u-button{to="/zh-cn/guides/project-workflows" size="xl"}
查看工作流架构
:::
:::u-button{to="/zh-cn/guides/adoption" color="neutral" variant="outline" size="xl"}
接入第一个检查
:::
::

::u-container{class="pb-16"}
:::card-group
::card{title="可下载产物" icon="i-lucide-git-pull-request" to="/zh-cn/examples/downloads#日常-ci"}
运行检查，下载本次构建的文件。
::
::card{title="Monorepo 包与文档站" icon="i-lucide-tag" to="/zh-cn/examples/monorepo"}
检查 workspace，发布子包并部署文档站。
::
:::

智能体可通过 `/mcp` 查询指南和样例，也可直接读取以下资源。

- :u-link[文档索引]{to="/llms.txt" external}
- :u-link[完整文档]{to="/llms-full.txt" external}
- :u-link[配置 Schema]{to="/project.schema.json" external}
- :u-link[发布 Skill]{to="/.well-known/skills/index.json" external}
::
