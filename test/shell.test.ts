import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { agentShell, CHECK_TIMEOUT_S } from "../src/shell.ts";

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
