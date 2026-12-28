import assert from "node:assert/strict";
import { it } from "node:test";
import { checkStages } from "../src/changes.ts";
import { blanked } from "../src/secrets.ts";

const X = "aZ09".repeat(10);

it("blanks the secrets it knows by their shape, and leaves the rest", () => {
	for (const secret of [
		...[`ghp_${X}`, `github_pat_${X}`, `glpat-${X}`, `npm_${X}`, `sk-ant-${X}`, `xoxb-${X}`, `AIza${X}`],
		...["AKIA" + "Q7".repeat(8), `eyJ${X}.eyJ${X}.${X}`],
		`-----BEGIN OPENSSH PRIVATE KEY-----\n${X}\n${X}\n-----END OPENSSH PRIVATE KEY-----`,
	])
		assert.equal(blanked(`before ${secret} after`), "before *** after", secret);
	assert.equal(blanked(`-----BEGIN PRIVATE KEY-----\n${X}`), "***");
	assert.equal(blanked("https://ann:hunter2@example.com/a.git"), "https://***@example.com/a.git");
	assert.equal(blanked(`Authorization: Bearer ${X}`), "Authorization: Bearer ***");
	assert.equal(blanked("NPM_TOKEN=hunter2x npm test"), "NPM_TOKEN=*** npm test");
	assert.equal(blanked('{"password": "hunter2x"}'), '{"password": "***"}');
	for (const plain of [
		"3 tokens left",
		"NPM_TOKEN=$NPM_TOKEN npm publish",
		"git@example.com:a/b.git",
		"a1".repeat(20),
	])
		assert.equal(blanked(plain), plain);
});

it("blanks a secret after a flag, a name or in an address, and no plain words or calls", () => {
	for (const [text, left] of [
		["--password hunter2hunter", "--password ***"],
		["--password hunterhunter -v", "--password *** -v"],
		[`--token ${X}`, "--token ***"],
		["DATABASE_PASSWORD hunter2hunter", "DATABASE_PASSWORD ***"],
		["curl -u me:hunter2 https://x", "curl -u me:*** https://x"],
		["curl --user 'me:hunter2' x", "curl --user 'me:***' x"],
		["mysql -h db -phunter2 x", "mysql -h db -p*** x"],
		["pwd=hunter2", "pwd=***"],
		[`Authorization: ${X}`, "Authorization: ***"],
		[`token%3D${X}`, "token%3D***"],
		[`https://${X}@example.com/a`, "https://***@example.com/a"],
		["password: hunter2x", "password: ***"],
		["http.extraheader=X-Zz: hunter two", "http.extraheader=X-Zz: ***"],
		["http.https://x.example/.extraheader X-Zz: hunter\nnext", "http.https://x.example/.extraheader X-Zz: ***\nnext"],
		["git -c http.extraHeader='X-Zz: hunter' push", "git -c http.extraHeader='X-Zz: ***' push"],
	])
		assert.equal(blanked(text!), left);
	for (const plain of [
		"password: required",
		"token = getToken()",
		"token=getToken()",
		"PWD=/Users/ann/work",
		"docker run -u 1000:1000 x",
		"docker login --password-stdin",
		"--token $TOKEN",
		'git -c http.extraheader="X-Zz: $VALUE" push',
		"http.extraheader is not set: skipped",
		"ssh://git@example.com/a",
		"mkdir -p a1b2c3d4",
	])
		assert.equal(blanked(plain), plain);
});

it("takes no workflow with a secret in a command", () => {
	const stage = { name: "Push", by: "anyone", waits: true, onFail: "retry" } as const;
	assert.throws(() => checkStages([{ ...stage, commands: [`curl -H 'x: ghp_${X}' x`] }]), /environment variable/);
	checkStages([{ ...stage, commands: ["NPM_TOKEN=$NPM_TOKEN npm publish"] }]);
});
