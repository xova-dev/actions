# Releasing

English | [简体中文](releasing.zh-CN.md)

Establish the version and authorization, then inspect the consumer release entry
and Git state. The release-it changelog plugin summarizes commits; it does not replace release notes
or migration decisions. Read [publication limits](adoption.md#publication-guarantees-and-limits)
and the [interface scope](architecture.md#scope-and-ownership) before live delivery.

Standard callers use [shared release/recovery orchestration](project-workflows.md). Product checks finish first; the toolkit then validates the native candidate, builds documentation when selected, publishes the checked tarball and deploys only after npm success.

## Package release

1. Check the pinned [release-it preset](release-it.md), consumer overrides and target
   branch. Preview the explicit version with `--dry-run`. Include necessary release
   notes, migrations or examples in the source and run the project's checks.
2. Once authorized, run the same command without `--dry-run` from a clean tracking
   branch. release-it updates the version and changelog, commits, tags and pushes.
3. Use only tag push to start publication. Protect the release tag pattern from
   unauthorized creation, movement or deletion. Do not also trigger on GitHub Release.
   The explicit checks/builds and native npm/pnpm
   packing verify the final candidate. package-verify-command can test that same
   file via TARBALL. Source and bytes are rechecked before npm OIDC publication,
   without lifecycle scripts or repacking. Required upstream jobs check the same expected-sha.
4. CI creates the GitHub Release after npm succeeds, using the matching version
   section of the tagged package's `CHANGELOG.md` (including migration notes).
   Missing, empty or ambiguous sections fail before npm. Only stable versions
   reach documentation deployment, using the matching source and artifact. docs-only
   sites can deploy independently. latest-release is optional, not a provider rule.

If OS/Node matrices are required, complete them for the exact candidate or include
them in the release graph. Shared actions do not guess required jobs; skipped or
missing checks do not become successful checks.

## Failure recovery

- **release-it stops partway:** inspect the worktree, local and remote refs, GitHub
  Release and CI before retrying. If the correct tag is already pushed but the
  Release is missing, check the tag workflow and confirm npm publication first.
  Do not bump again, move the tag or start a second tag-triggered publication.
- **Checks/packing/tarball verification fail:** correct and reverify the candidate. Changing tags still
  follows project authorization.
- **Transient check failure:** use GitHub's **Re-run failed jobs**, not **Re-run all jobs**.
- **npm job succeeded, announcement failed:** rerun only the failed announcement job.
  If that is not possible, confirm the published package/version and original tag SHA,
  then manually create the missing Release from that tag's changelog, preserving its prerelease status.
  Never overwrite a conflicting Release or republish npm to repair reporting.
- **npm outcome unclear or receipt failed:** do not rerun the publisher. Check the npm logs,
  registry and provenance first; a missing receipt or temporary 404 is not proof of failure.
  If publication is confirmed, use the manual announcement procedure above.
- **Repository preflight fails:** correct package.json repository to match the
  consumer GitHub repository, including case, then reverify the candidate.
  A Git remote or a Trusted Publisher entry does not fill missing package metadata.
- **npm succeeds, docs fail:** do not republish the immutable version. Confirm native
  npm publication using logs, the [saved result/summary](publication-results.md) and provenance even if the npm job or overall workflow failed. Use a thin
  docs-recover.yml call at the confirmed release tag with published-sha. Shared recovery
  rebuilds that source and passes it as expected-sha to deployment without invoking npm.
- **Artifacts expire or fail validation:** rebuild from the confirmed source
  using the current builder. Recovery uploads/deploys a new artifact in its own run.
  Do not substitute newer main content or invent missing metadata.

For stable-release sites, select deployment-policy=latest-stable in shared release/recovery.
It runs latest-release within the serialized provider job and conditions the adapter
on eligible=true; only custom composite callers wire these steps themselves. An old release, prerelease or draft
yields false. A first prerelease needs no existing stable release: the policy
checks its type before requesting latest. Missing releases, API failures and
stable candidate source mismatches fail. Follow the examples' ordering so environment
approval or queue waits do not leave an earlier eligibility decision stale.

Configure Trusted Publishing, environments and the provider before first use, as
in [adoption](adoption.md#configure-a-consumer). A workflow trigger or local test is
not a publication/deployment result or authorization.

## Upgrading the shared interface

Pin a verified full SHA. Validate action/workflow inputs, outputs, defaults,
failure/skip semantics and artifact format against independent npm, subpackage,
docs-only and multi-site fixtures, then affected Matrix/RSP examples. Stable
breaking changes require a new major interface; internal lib paths are not an API.
The draft v1 remains a placeholder until remote validation and publication.
