import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { agentShell, CHECK_TIMEOUT_S, markOf, settingsOf } from "../src/shell.ts";

type Api = Parameters<typeof agentShell>[0];
const answering = (result: object, calls: { command: string; timeout: number }[] = []) =>
	agentShell(
		{
			executeTool: async (_name: string, args: { command: string; timeout: number }) => {
				calls.push(args);
				return { taskId: 1, isError: true, diagnostics: [], ...result };
			},
		} as unknown as Api,
		context,
	);
const error = (message: string) => ({ diagnostics: [{ severity: "error", message }] });

it("goes to a folder whatever its name, and gives the timeout", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-shell-")));
	const folder = join(dir, 'it\'s $(touch never) "x"');
	mkdirSync(folder);
	const calls: { command: string; timeout: number }[] = [];
	await answering({ structuredOutput: { exitCode: 0, output: "" } }, calls)("pwd; ls -A", folder);
	assert.equal(execFileSync("bash", ["-c", calls[0]!.command], { cwd: dir, encoding: "utf8" }), `${folder}\n`);
	assert.equal(calls[0]!.timeout, CHECK_TIMEOUT_S);
	rmSync(dir, { recursive: true });
});

it("takes an exit code and a timeout as the command's result, and refuses the rest", async () => {
	const ended = answering({ structuredOutput: { exitCode: 2, output: "no" }, ...error("exit 2") });
	assert.deepEqual(await ended("x", "/"), { code: 2, output: "no" });
	const timedOut = `Command timed out after ${CHECK_TIMEOUT_S} seconds`;
	const late = answering({ ...error(timedOut), durationMs: CHECK_TIMEOUT_S * 1000 - 5 });
	assert.deepEqual(await late("x", "/"), { code: null, output: timedOut });
	// The duration counts the wait for a person's answer too.
	const denied = answering({ ...error("Tool call blocked: no"), durationMs: CHECK_TIMEOUT_S * 1000 + 5 });
	await assert.rejects(denied("x", "/"), /Nothing was recorded.*blocked/);
	await assert.rejects(
		answering(error("Tool bash is not available"))("x", "/"),
		/Nothing was recorded.*not available/,
	);
	await assert.rejects(answering({ ...error("switched off"), durationMs: 3 })("x", "/"), /switched off/);
});

for (const [what, how] of [
	["a heavy command", { heavy: "own" }],
	["a stage's command", { stage: true }],
] as const)
	it(`ends ${what} when the worker that runs it is killed outright`, async () => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-shell-")));
		const calls: { command: string; timeout: number }[] = [];
		const api = {
			executeTool: async (_name: string, args: { command: string; timeout: number }) => {
				calls.push(args);
				return { taskId: 1, isError: false, diagnostics: [], structuredOutput: { exitCode: 0, output: "" } };
			},
		} as unknown as Api;
		await agentShell(api, context, how)("echo $$ > pid; sleep 60; true", dir);
		// As Pi's bash tool: bash leads a process group of its own.
		const start =
			'require("node:child_process").spawn("bash", ["-c", process.argv[1]], { detached: true, stdio: "ignore" }); setInterval(() => {}, 1000);';
		const worker = spawn(process.execPath, ["-e", start, calls[0]!.command], { stdio: "ignore" });
		const wait = () => new Promise((done) => setTimeout(done, 100));
		const pid = join(dir, "pid");
		for (let i = 0; i < 50 && !(existsSync(pid) && readFileSync(pid, "utf8").endsWith("\n")); i++) await wait();
		const bash = Number(readFileSync(pid, "utf8"));
		const alive = () => {
			try {
				return process.kill(-bash, 0);
			} catch {
				return false;
			}
		};
		try {
			assert.equal(alive(), true);
			worker.kill("SIGKILL");
			for (let i = 0; i < 50 && alive(); i++) await wait();
			assert.equal(alive(), false);
		} finally {
			if (alive()) process.kill(-bash, "SIGKILL");
			worker.kill("SIGKILL");
			rmSync(dir, { recursive: true });
		}
	});

it("keeps git's hooks off in a stage, also where a command turns them on, and settings of the environment out", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-shell-")));
	const calls: { command: string; timeout: number }[] = [];
	const api = {
		executeTool: async (_name: string, args: { command: string; timeout: number }) => {
			calls.push(args);
			return { taskId: 1, isError: false, diagnostics: [], structuredOutput: { exitCode: 0, output: "" } };
		},
	} as unknown as Api;
	const command = `git init -q; mkdir on; printf '#!/bin/sh\\ntouch ran\\n' > on/post-commit; chmod +x on/post-commit
git config core.hooksPath on; git commit -q --allow-empty -m x; git log -1 --format=%an; ls`;
	await writeFileSync(settingsOf(dir), "[user]\n\tname = Ann\n\temail = a@example.com\n");
	await agentShell(api, context, { stage: true })(command, dir, dir);
	const env = {
		...process.env,
		...{ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Eve", GIT_DIR: "/nowhere" },
	};
	assert.equal(
		execFileSync("bash", ["-c", calls[0]!.command], { env, encoding: "utf8" }),
		"Ann\non\nswarm-began\nswarm-settings\n",
	);
	rmSync(dir, { recursive: true });
});

it("ends what a stage's command left running, keeps its exit code, and marks that it began", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-shell-")));
	const calls: { command: string; timeout: number }[] = [];
	const api = {
		executeTool: async (_name: string, args: { command: string; timeout: number }) => {
			calls.push(args);
			return { taskId: 1, isError: false, diagnostics: [], structuredOutput: { exitCode: 0, output: "" } };
		},
	} as unknown as Api;
	const gitDir = join(dir, "it's");
	mkdirSync(gitDir);
	const began = markOf(gitDir);
	for (const code of [0, 3]) {
		const command = `(trap '' TERM; sleep 60; true) >/dev/null 2>&1 & echo $! > pid; exit ${code}`;
		await agentShell(api, context, { stage: true })(command, dir, gitDir);
		const child = spawn("bash", ["-c", calls.at(-1)!.command], { detached: true, stdio: "ignore" });
		const exit = await new Promise((done) => child.on("exit", done));
		assert.equal(exit, code);
		assert.throws(() => process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0), /ESRCH/);
		assert.equal(existsSync(began), true);
		rmSync(began);
	}
	rmSync(dir, { recursive: true });
});
