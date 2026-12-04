# Releasing

English | [简体中文](releasing.zh-CN.md)

Establish the version and authorization, then inspect the consumer release entry
and Git state. The release-it changelog plugin summarizes commits; it does not replace release notes
or migration decisions. Read [publication limits](adoption.md#publication-guarantees-and-limits)
and the [interface scope](architecture.md#scope-and-ownership) before live delivery.

Standard callers use [shared release and deployment orchestration](project-workflows.md). Product checks finish first; the toolkit then validates the native candidate, builds documentation when selected, publishes the checked tarball and deploys only after npm success.

For standalone GitHub Releases, follow the [release assets example](../examples/release-assets/publish.yml). Resume an interrupted GitHub Release job with the original tag, SHA and artifact. For manual recovery, verify every configured file and digest before making the draft public.

## Package release

1. Check the pinned [release-it preset](release-it.md), consumer overrides and target
   branch. Preview the explicit version with `--dry-run`. Include necessary release
   notes, migrations or examples in the source and run the project's checks.
2. Once authorized, run the same command without `--dry-run` from a clean tracking
   branch. release-it updates the version and changelog, commits, tags and pushes.
3. Use only tag push to start publication. Protect the release tag pattern from
   unauthorized creation, movement or deletion. Do not also trigger on GitHub Release.
   The explicit checks/builds and native npm/pnpm
   packing verify the final candidate. tarball-verify-command can test that same
   file via TARBALL. Source and bytes are rechecked before npm OIDC publication,
   without lifecycle scripts or repacking. Required upstream jobs check the same expected-sha.
4. CI creates the GitHub Release after npm succeeds, using the matching version
   section of the tagged package's `CHANGELOG.md` (including migration notes).
   Missing, empty or ambiguous sections fail before npm. Only stable versions
   reach documentation deployment, using the matching source and artifact. docs-only
   sites can deploy independently. check-release-eligibility is optional, not a provider rule.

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
- **Announcement succeeded, docs deployment failed.** If the original artifact is available, rerun the failed deployment job in the original run. If it expired, confirm the published stable Release tag and its commit SHA. From a trusted consumer workflow, rebuild that SHA once and deploy in the same run, using the same compatible toolkit pin and project config for both jobs. This recovery requires no npm publication or tag changes.
  - **Before migration (`docs` config).** Use the original toolkit SHA. Call `check.yml` with `kind: docs` and `source-sha`, then pass its `source-sha` as `expected-sha`, its `artifact-id` and the confirmed `release-tag` to `docs-deploy.yml`.
  - **After migration (`artifact` config).** Call `check.yml` with `task: artifact` and `source-sha`, then pass its `source-sha`, its `artifact-id` and the confirmed `release-tag` to `deploy.yml` with `target: production`.
  - Keep the production environment and concurrency gate. With `latest-stable`, a superseded release is skipped. Use the [historical preview](project-workflows.md#previewing-historical-versions) to inspect it.

For stable-release sites, select deployment-policy=latest-stable in shared deployment.
It runs check-release-eligibility within the serialized provider job and conditions the adapter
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
