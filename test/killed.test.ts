// What a killed worker or server leaves of a stage: its folder has a copy of git settings, which can hold a password.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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

writeFileSync(join(repo, ".git/info/exclude"), "node_modules\n");
mkdirSync(join(repo, "node_modules"));
/** A Pi with a stage whose command runs, or whose packages are being copied by the `cp` in folder `bin`. */
async function pi(name: string, bin?: string) {
	const [dataDir, out] = [temp(`swarm-kill-${name}-`), join(temp("swarm-kill-out-"), "out")];
	const flags = ["--disable-warning=ExperimentalWarning", "--import", join(ROOT, "test/register.mjs")];
	const child = spawn(
		process.execPath,
		[...flags, join(ROOT, "test/killed.node.ts"), dataDir, repo, out, ...(bin ? ["copy"] : [])],
		{
			cwd: ROOT,
			env: {
				...process.env,
				GIT_CONFIG_GLOBAL: settings,
				OUT: out,
				...(bin ? { PATH: `${bin}:${process.env.PATH}` } : {}),
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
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
	const [worker, folder, pid] = readFileSync(out, "utf8").trim().split(" ") as [string, string, string?];
	const copy = join(folder, ".git/swarm-settings");
	assert.match(readFileSync(copy, "utf8"), /zzpw12345/);
	assert.notEqual(Number(worker), child.pid);
	return {
		child,
		dataDir,
		worker: Number(worker),
		folder,
		pid: Number(pid),
		...(JSON.parse(line) as { session: SessionId; thing: ThingId }),
	};
}

let other: Awaited<ReturnType<typeof pi>>;
/** Kills that Pi's server, and waits until it is gone: another starts on its data only then. */
const killed = ({ child }: Awaited<ReturnType<typeof pi>>) =>
	new Promise<void>((done) => {
		child.once("exit", () => done());
		child.kill("SIGKILL");
	});
/** Starts a server on the data of a killed Pi; `flow`: what its board shows. */
async function again({ dataDir, session, thing }: Awaited<ReturnType<typeof pi>>) {
	const t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER], dataDir }, context);
	const link = await t.client(await owner(t, context), context);
	const flow = () =>
		link.root(async (ctx) => {
			const ref = await ctx.get(SwarmKind.contract, { workspace: session, thing: thing as SwarmId });
			return withTicks(ref, "read")!.flow.value;
		}, context);
	return { t, flow };
}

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
		await killed(other);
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

it(
	"ends a copy of packages with its killed worker, and clears its folder at the second try",
	{ timeout: 100_000 },
	async () => {
		const bin = temp("swarm-kill-bin-");
		// Goes on for 40 s, and leaves a folder that can't be emptied.
		writeFileSync(
			join(bin, "cp"),
			`#!/bin/sh
mkdir -p "$3/locked" && : > "$3/locked/x" && chmod 555 "$3/locked"
echo "$(ps -o ppid= -p "$(ps -o pgid= -p $$ | tr -d ' ')" | tr -d ' ') $(pwd -P) $$" > "$OUT.new" && mv "$OUT.new" "$OUT"
i=0; while [ $i -lt 400 ]; do : > "$3/$i"; i=$((i + 1)); sleep 0.1; done
`,
		);
		chmodSync(join(bin, "cp"), 0o755);
		const { worker, folder, pid } = await pi("copy", bin);
		const copies = () => spawnSync("ps", ["-p", String(pid)]).status === 0;
		assert.equal(copies(), true);
		process.kill(worker, "SIGKILL");
		for (const end = Date.now() + 5_000; Date.now() < end && copies(); ) await settled();
		const ended = !copies();
		// The first try takes the settings, and fails at the rest.
		const cleared = await gone(join(folder, ".git/swarm-settings"), 15_000);
		await settled(500);
		const there = existsSync(folder);
		chmodSync(join(folder, "node_modules/locked"), 0o755);
		assert.deepEqual({ ended, cleared, there }, { ended: true, cleared: true, there: true });
		assert.equal(await gone(folder, 10_000), true, "at the second try");
	},
);

it("shows the folder it can't clear, until a person deleted it", { timeout: 110_000 }, async () => {
	const bin = temp("swarm-kill-bin-");
	writeFileSync(
		join(bin, "cp"),
		`#!/bin/sh
mkdir -p "$3/locked" && : > "$3/locked/x" && chmod 555 "$3/locked"
echo "$(ps -o ppid= -p "$(ps -o pgid= -p $$ | tr -d ' ')" | tr -d ' ') $(pwd -P) $$" > "$OUT.new" && mv "$OUT.new" "$OUT"
sleep 40
`,
	);
	chmodSync(join(bin, "cp"), 0o755);
	const one = await pi("kept", bin);
	await killed(one);
	const { t, flow } = await again(one);
	try {
		const kept = async (there: boolean, ms: number) => {
			for (const end = Date.now() + ms; Date.now() < end && ((await flow()).kept !== undefined) !== there; )
				await settled();
			return (await flow()).kept;
		};
		assert.deepEqual(await kept(true, 30_000), [{ path: one.folder, why: "failed" }]);
		chmodSync(join(one.folder, "node_modules/locked"), 0o755);
		rmSync(one.folder, { recursive: true });
		assert.equal(await kept(false, 40_000), undefined);
	} finally {
		await t.close(context);
	}
});
