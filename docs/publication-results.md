# npm publication results

English | [简体中文](publication-results.zh-CN.md)

Only after release-it's native npm publisher confirms publication does the toolkit record publication-result.json, append a GitHub job summary and upload the JSON as a same-run artifact. Merely reaching afterRelease is not proof: a skipped publisher produces no successful record. Reporting happens before any downstream documentation deployment; a later deployment failure does not remove the npm evidence.

## Contents and outputs

The JSON uses schemaVersion=1 and status=published. It records repository, packageName, version (the npm registry version), sourceVersion (including build metadata), npmTag, releaseTag, sourceSha, tarballSha256, runId, runAttempt and runUrl. The `npmTag` field records the resolved `npm.dist-tag` (for example, `latest` or `next`). Run fields are null when unavailable in local fixtures. The digest is the original SHA-256 already checked immediately before publication; reporting never repacks or changes the tarball.

The public publish-npm action and publish.yml expose source-sha, version, tarball-sha256 and receipt-artifact-name. The last output is the artifact name, not a local file path. Its safe name includes a bounded package label and a package/version fingerprint, so scoped packages and separate package identities do not collide. The artifact contains only publication-result.json; it does not upload the tarball, npm configuration, tokens or the process environment. Retention follows repository defaults.

## Confirm publication

Inspect the npm job summary and `publication-result.json` even when the overall run failed. Match the repository, package, version and source SHA against npm logs, registry and provenance. For failed announcements or deployments, see [failed jobs](releasing.md#failure-recovery).

## Failure boundaries

Failed candidate checks, pack checks, tarball verification, npm dry-run configuration, skipped publication and failed npm publication produce no successful result or publication artifact. The final candidate and original tarball checks still run before npm.

If the Markdown summary cannot be written, a visible warning is emitted and the saved JSON is still uploaded; publication outputs remain available. This presentation failure does not turn successful publication into a failed job when the result upload succeeds.

If writing the JSON or `GITHUB_OUTPUT` fails, the job fails before receipt upload and explicitly warns that npm already succeeded: do not republish. If `GITHUB_OUTPUT` fails, the JSON has already been written locally. A receipt-upload failure also fails the job, while the summary normally remains available. Do not rely on a downloadable receipt after these failures; runner-local files are ephemeral. Inspect native npm logs, registry state and provenance instead of automatically republishing the immutable version. Expired artifacts likewise require job/provenance evidence.
