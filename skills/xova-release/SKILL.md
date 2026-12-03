---
name: xova-release
description: Preview, deliver or verify a consumer release using release-it and Xova Actions. Use when reviewing a version, releasing to GitHub or checking downstream npm and docs delivery.
---

# Xova Release

Read the project's instructions, installed release-it entry, pinned preset and
overrides, publication trigger and Git state. Do not assume an older pin delivers
to GitHub. Establish the requested version and scope; preserve unrelated work.

**Preview.** Use the installed CLI with the explicit version and `--dry-run`.
Review the version and notes against user-facing changes. Include migration
instructions or examples in the source before delivery; generated summaries do
not establish their completeness. For preview or local preparation only, do not
drop `--dry-run` with the delivery preset.

**Deliver.** For an authorized release using the delivery preset, verify a clean
branch tracking the intended remote. Run the same command without `--dry-run`
once: release-it updates version/changelog, commits, tags and pushes. The tag
push authorizes CI publication. Do not create a GitHub Release or publish npm
locally; no local GitHub API credential is needed.

**Verify CI.** Follow the project's actual trigger. Only complete, successful
checks at the tagged SHA qualify for reuse; otherwise run the required checks.
Consumer-owned docs-only checks, cache hits and parent CI are not full CI evidence.
Use native failed-job reruns for transient check failures. CI tests and publishes
the same `TARBALL`, announces that version's tagged changelog on GitHub, then
deploys stable documentation under project policy.
Keep paid or external checks within their authorized scope.

**Retry failed jobs.** Inspect local and remote refs, the GitHub
Release, CI results, registry version/dist-tag and intended site. A GitHub Release
is not proof of npm publication. If the tag was pushed, check its SHA and do not
bump again or move it. If the npm job succeeded, rerun only the failed announcement.
If npm may have published, stop; inspect logs and registry provenance before any retry.
Once publication is confirmed, a maintainer can create a missing Release using the
original tag's changelog and release type. Do not overwrite a conflicting Release.
Rerun failed docs deployment with its original artifact. If it has expired, manually rebuild
from the confirmed stable tag and SHA when needed.
