import { execFileSync } from "node:child_process";
// src/git.ts
function git(...args) {
	return execFileSync("git", args, {
		encoding: "utf8",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	}).trim();
}
function assertClean() {
	git("diff", "--quiet", "--no-ext-diff");
	git("diff", "--cached", "--quiet", "--no-ext-diff");
}
function sha(value) {
	if (!value || !/^[0-9a-f]{40}$/.test(value)) throw new Error("An exact source SHA is required.");
	return value;
}
function source(env) {
	assertClean();
	const head = git("rev-parse", "HEAD");
	if (head !== sha(env.EXPECTED_SHA)) throw new Error("Checkout differs from the selected source.");
	return { "source-sha": head };
}
export { assertClean, git, sha, source };
