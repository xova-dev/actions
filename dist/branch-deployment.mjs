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
function readDeploymentHistory(env) {
	try {
		return { "base-sha": deployedSource(env) };
	} catch {
		console.log("::warning::Could not confirm deployment history. Running a full artifact build.");
		return { "base-sha": "" };
	}
}
function deployedSource(env) {
	const repository = env.GITHUB_REPOSITORY;
	const base = `repos/${repository}`;
	const environment = env.DEPLOYMENT_ENVIRONMENT || (env.PROVIDER === "github-pages" ? "github-pages" : "docs-production");
	const [deployment] = github(`${base}/deployments?environment=${encodeURIComponent(environment)}&per_page=1`);
	if (!deployment || deployment.environment !== environment || deployment.task !== "deploy") return "";
	const [status] = github(`${base}/deployments/${deployment.id}/statuses?per_page=1`);
	if (status?.state !== "success") return "";
	const prefix = `${env.GITHUB_SERVER_URL || "https://github.com"}/${repository}/actions/runs/`;
	const match = status.log_url?.startsWith(prefix) && /^(\d+)\/job\/(\d+)$/.exec(status.log_url.slice(prefix.length));
	if (!match) return "";
	let job;
	try {
		job = github(`${base}/actions/jobs/${match[2]}`);
	} catch (error) {
		if (String(error?.stderr ?? "").includes("HTTP 404")) return "";
		throw error;
	}
	const stepName = `Deploy ${env.CONFIG_FILE} to ${env.PROVIDER} at ${deployment.sha}`;
	return job.conclusion === "success" && job.head_sha === deployment.sha && job.steps.some((step) => step.name === stepName && step.conclusion === "success") ? sha(deployment.sha) : "";
}
export { branchEligibility, readDeploymentHistory };
