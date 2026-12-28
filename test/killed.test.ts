// What a killed worker or server leaves of a stage: its folder has a copy of git settings, which can hold a password.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId, type ThingId, withTicks } from "@earendil-works/pi-roam/v1";
import { owner, TEST_MODEL_PROVIDER, testServer } from "@earendil-works/pi-roam/v1/testing";
import { type SwarmId, SwarmKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const made: string[] = [];
const started: ChildProcess[] = [];
const temp = (name: string) => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
	made.push(dir);
	return dir;
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const settled = (ms = 200) => new Promise((done) => setTimeout(done, ms));
const gone = async (path: string, ms: number) => {
	for (const end = Date.now() + ms; Date.now() < end && existsSync(path); ) await settled();
	return !existsSync(path);
};
after(async () => {
	for (const child of started) child.kill("SIGKILL");
	// Their workers end by themselves, and write until then.
	await settled(3_000);
	for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const settings = join(temp("swarm-kill-global-"), "config");
writeFileSync(
	settings,
	'[user]\n\tname = T\n\temail = t@example.com\n[credential]\n\thelper = "!echo password=zzpw12345"\n',
);
const repo = temp("swarm-kill-repo-");
const remote = temp("swarm-kill-remote-");
git(remote, "init", "-q", "--bare", "-b", "main");
git(repo, "init", "-q", "-b", "main");
git(repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "one");
git(repo, "remote", "add", "origin", remote);
git(repo, "push", "-q", "origin", "main");

/** A Pi with a stage whose command runs. */
async function pi(name: string) {
	const [dataDir, out] = [temp(`swarm-kill-${name}-`), join(temp("swarm-kill-out-"), "out")];
	const flags = ["--disable-warning=ExperimentalWarning", "--import", join(ROOT, "test/register.mjs")];
	const child = spawn(process.execPath, [...flags, join(ROOT, "test/killed.node.ts"), dataDir, repo, out], {
		cwd: ROOT,
		env: { ...process.env, GIT_CONFIG_GLOBAL: settings },
		stdio: ["ignore", "pipe", "pipe"],
	});
	started.push(child);
	let said = "";
	child.stderr!.on("data", (text) => {
		said += text;
	});
	const line = await new Promise<string>((done, failed) => {
		child.stdout!.on("data", (text) => /^\{.*\}$/m.test(String(text)) && done(String(text).match(/^\{.*\}$/m)![0]));
		child.on("exit", (code) => failed(new Error(`It ended with ${code}: ${said.slice(-2_000)}`)));
	});
	child.removeAllListeners("exit");
	child.on("error", () => {});
	const [worker, folder] = readFileSync(out, "utf8").trim().split(" ") as [string, string];
	const copy = join(folder, ".git/swarm-settings");
	assert.match(readFileSync(copy, "utf8"), /zzpw12345/);
	assert.notEqual(Number(worker), child.pid);
	return {
		child,
		dataDir,
		worker: Number(worker),
		folder,
		...(JSON.parse(line) as { session: SessionId; thing: ThingId }),
	};
}

let other: Awaited<ReturnType<typeof pi>>;

it(
	"clears the folder a killed worker left, and none of another Pi whose stage runs",
	{ timeout: 100_000 },
	async () => {
		other = await pi("other");
		const one = await pi("one");
		// The worker the command ran in, a child of that Pi.
		const parent = execFileSync("ps", ["-o", "ppid=", "-p", String(one.worker)], { encoding: "utf8" }).trim();
		assert.equal(Number(parent), one.child.pid);
		process.kill(one.worker, "SIGKILL");
		assert.equal(await gone(one.folder, 15_000), true, "after the worker was killed");
		assert.match(readFileSync(join(other.folder, ".git/swarm-settings"), "utf8"), /zzpw12345/);
	},
);

it(
	"clears the folder a killed server left once it starts again, and still asks a person",
	{ timeout: 100_000 },
	async () => {
		other.child.kill("SIGKILL");
		const t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER], dataDir: other.dataDir }, context);
		try {
			assert.equal(await gone(other.folder, 30_000), true, "after the server was killed");
			const link = await t.client(await owner(t, context), context);
			const now = await link.root(async (ctx) => {
				const params = { workspace: other.session, thing: other.thing as SwarmId };
				const { needs, mayHaveRun } = withTicks(await ctx.get(SwarmKind.contract, params), "read")!.flow.value
					.changes[0]!;
				return [needs, mayHaveRun];
			}, context);
			assert.deepEqual(now, ["approval", true]);
		} finally {
			await t.close(context);
		}
		assert.equal(git(remote, "branch", "--list", "pushed"), "");
	},
);
