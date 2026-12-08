import { execFileSync } from "node:child_process";
import { sha } from "./git.mjs";
// src/branch-deployment.ts
function github(path) {
	return JSON.parse(execFileSync("gh", ["api", path], {
		encoding: "utf8",
		timeout: 3e4
	}));
}
function branchEligibility(env, api = github) {
	const candidate = sha(env.EXPECTED_SHA);
	if (!env.BRANCH || env.GITHUB_REF !== `refs/heads/${env.BRANCH}` || env.GITHUB_SHA !== candidate) throw new Error("Branch deployment requires the native event SHA on the configured branch.");
	const ref = api(`repos/${env.GITHUB_REPOSITORY}/git/ref/heads/${encodeURIComponent(env.BRANCH)}`);
	return { eligible: String(sha(ref.object.sha) === candidate) };
}
export { branchEligibility };
