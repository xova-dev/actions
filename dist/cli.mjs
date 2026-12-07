import { appendFileSync, mkdirSync } from "node:fs";
import process from "node:process";
import { required } from "./env.mjs";
// src/cli.ts
const commands = {
	"source": async () => (await import("./git.mjs")).source,
	"select-deployment-build": async () => (await import("./artifact-selection.mjs")).selectDeploymentBuild,
	"checked-ci": async () => (await import("./checked-ci.mjs")).checkedCI,
	"check-deployment-eligibility": async () => (await import("./check-release-eligibility.mjs")).checkDeploymentEligibility,
	"check-release-notes": async () => (await import("./github-release.mjs")).checkReleaseNotes,
	"github-release": async () => (await import("./github-release.mjs")).githubRelease,
	"npm-candidate": async () => (await import("./npm.mjs")).candidate,
	"artifact-pack": async () => (await import("./artifact.mjs")).packArtifact,
	"artifact-download-directory": async () => (await import("./artifact.mjs")).downloadDirectory,
	"artifact-validate": async () => (await import("./artifact.mjs")).validate,
	"worker-prepare": async () => (await import("./artifact.mjs")).prepareWorker,
	"worker-preview-url": async () => (await import("./artifact.mjs")).previewUrl
};
const name = process.env.INPUT_COMMAND ?? "";
async function main() {
	if (!Object.hasOwn(commands, name)) throw new Error("Unknown toolkit command.");
	const command = await commands[name]();
	if (process.env.RUNNER_TEMP) mkdirSync(process.env.RUNNER_TEMP, { recursive: true });
	process.chdir(required(process.env, "INPUT_WORKING-DIRECTORY"));
	const outputs = await command(process.env);
	for (const [key, value] of Object.entries(outputs)) {
		if (/[\r\n]/.test(String(value))) throw new Error("Action outputs cannot contain newlines.");
		appendFileSync(required(process.env, "GITHUB_OUTPUT"), `${key}=${value}\n`);
	}
}
main().catch((error) => {
	if (name === "checked-ci" && error?.code === "INVALID_CI_INPUT") appendFileSync(required(process.env, "GITHUB_OUTPUT"), "input-error=true\n");
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
export {};
