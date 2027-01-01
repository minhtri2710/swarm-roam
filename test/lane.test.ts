// Checks and stages beside the Lane plugin itself. LANE_ROAM names a checkout of it: one that holds whole suites back from
// bash, or one from before that. Unset, they run where there is no lane.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type PiRoamPrincipal,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { type ChangeView, type Evidence, type Stage, type SwarmId, SwarmKind, type Verdict } from "../contract.ts";

const LANE = process.env.LANE_ROAM;
if (LANE !== undefined) assert.ok(existsSync(join(LANE, "plugin.json")), "LANE_ROAM is a checkout of the Lane plugin");
/** Whether that Lane holds whole suites back. */
const holds = LANE !== undefined && existsSync(join(LANE, "src/guard.ts"));

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const T = "tools.beowulf__swarm__swarm__";
type Call = Ctx<PiRoamPrincipal>;

let server: TestServer;
let h: TestHarness;
let dir: string;
/** What the suite's process was given, outside the repository. */
let seen: string;
let swarm: SwarmId;
let project: WorkspaceId;

const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
/** A commit whose whole suite, "npm test", does what `suite` says; its id. */
function commit(suite: string): string {
	writeFileSync(join(dir, "suite.sh"), suite);
	git("add", ".");
	git("commit", "-q", "--allow-empty", "-m", "suite");
	return git("rev-parse", "HEAD");
}

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-lane-")));
	const out = realpathSync(mkdtempSync(join(tmpdir(), "swarm-seen-")));
	seen = join(out, "seen");
	writeFileSync(join(out, "config"), "[user]\n\tname = T\n\temail = t@example.com\n");
	process.env.GIT_CONFIG_GLOBAL = join(out, "config");
	// The suite would find these set where it runs in the lane itself.
	for (const name of ["VITEST_MAX_WORKERS", "CARGO_BUILD_JOBS", "GOFLAGS", "LANE_WORKERS"]) delete process.env[name];
	git("init", "-q", "-b", "main");
	const test = `env | grep -E '^(VITEST|CARGO_B|GOF|LANE_W)' | sort > '${seen}'; sh ./suite.sh`;
	writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test } }));
	writeFileSync(join(dir, "Cargo.toml"), "");
	writeFileSync(join(dir, "go.mod"), "module x\n");
	commit("exit 0\n");
	git("init", "-q", "--bare", "-b", "main", join(out, "remote"));
	git("remote", "add", "origin", join(out, "remote"));
	git("push", "-q", "origin", "main");
	const plugins = [ROOT, ...(LANE === undefined ? [] : [LANE])];
	server = await testServer({ plugins: [...plugins, TEST_MODEL_PROVIDER] }, context);
	const machine = await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		return (await until(thing, (id) => id !== "", within("This device", ctx))) as MachineId;
	}, context);
	h = await testHarness(
		server,
		{
			plugins: [...plugins, ...["environments", "subagents", "tools"].map(builtInPlugin)],
			settings: "agent thing",
			location: { machine, folder: dir as FolderPath },
		},
		context,
	);
	h.respond(Array.from({ length: 300 }, () => answer) as never);
	const members = [{ name: "vera", brief: "Check", verifier: true }];
	swarm = (await main<{ swarm: SwarmId }>(`return await ${T}plan(${JSON.stringify({ goal: "G", members })})`)).swarm;
	await asOwner(async (ctx) => {
		const ref = await ctx.get(SwarmKind.contract, { workspace: h.workspace, thing: swarm });
		await withTicks(ref, "decide")!.approve({ revision: 1 }, ctx);
	});
	await main(
		`await ${T}tasks(${JSON.stringify({ swarm, items: [{ id: "all", title: "All", owner: "vera" }] })}); return {};`,
	);
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
	for (const made of [dir, seen && join(seen, "..")]) if (made) rmSync(made, { recursive: true, force: true });
});
beforeEach(() => rmSync(seen, { force: true }));

const waiting: string[] = [];
function answer({ messages }: { messages: readonly Message[] }) {
	const main = JSON.stringify(messages.find(({ role }) => role === "user")).includes("go main");
	const code = main ? waiting.shift() : undefined;
	if (code === undefined) return fauxAssistantMessage("done");
	return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
}
/** Runs `code` as the main agent's script; what it returned. */
async function main<A>(code: string): Promise<A> {
	waiting.push(code);
	await h.ask("go main", context);
	const { text, isError } = h.results().at(-1)!;
	assert.equal(isError, false, text);
	return JSON.parse(text.slice(text.search(/[[{]/)));
}
const asOwner = async <A>(act: (ctx: Call) => Promise<A>) =>
	(await server.client(await owner(server, context), context)).root(act, context);

const check = (sha: string, command = "npm test") =>
	`return await ${T}check(${JSON.stringify({ swarm, task: "all", commit: sha, verdict: "pass", summary: "ran it", commands: [command] })});`;
const verdict = async () =>
	(await main<{ tasks: { verdict?: Verdict }[] }>(`return await ${T}read({ swarm: "${swarm}" })`)).tasks[0]!.verdict;
/** What the suite was given. Old lanes give nothing, and bash doesn't either. */
const given = () => readFileSync(seen, "utf8");
function limited() {
	const n = /^LANE_WORKERS=(\d+)$/m.exec(given())?.[1];
	assert.ok(n, given());
	assert.equal(given(), `CARGO_BUILD_JOBS=${n}\nGOFLAGS=-p=${n}\nLANE_WORKERS=${n}\nVITEST_MAX_WORKERS=${n}\n`);
}
/** Waits until nobody holds or waits for the lane. */
const freed = async () => {
	if (LANE === undefined) return;
	const { Lane } = await import(pathToFileURL(join(LANE, "contract.ts")).href);
	await asOwner(async (ctx) => {
		const { seats } = (await ctx.get(Lane, {})) as unknown as { seats: never };
		await until(seats, (now: readonly unknown[]) => now.length === 0, within("the free lane", ctx));
	});
};

it("runs a check's whole suite, in the lane where that holds it back, and records what it came to", async () => {
	const good = commit("exit 0\n");
	const { result } = await main<{ result: Verdict }>(check(good));
	assert.deepEqual([result.pass, result.sha, result.exitCode], [true, good, undefined]);
	if (holds) limited();
	else assert.equal(given(), "");
	const bad = commit("echo two failed; exit 3\n");
	await main(check(bad));
	const told = (await verdict())!;
	assert.deepEqual([told.pass, told.sha, told.exitCode, told.command], [false, bad, 3, "npm test"]);
	assert.match(told.output!, /two failed/);
	await freed();
});

it("runs a light check with bash, outside the lane", async () => {
	const sha = commit("exit 0\n");
	const light = `env | grep LANE_WORKERS > '${seen}'; sh ./suite.sh`;
	assert.equal((await main<{ result: Verdict }>(check(sha, light))).result.pass, true);
	assert.equal(given(), "");
});

it("records nothing where the agent has no lane to run it in, and says that it was blocked", async () => {
	const sha = commit("exit 0\n");
	const before = await verdict();
	const tools = ["codemode", "bash", "beowulf__swarm__swarm"];
	const code = check(sha)
		.replace(/^return /, "const said = ")
		.replace(/;$/, "");
	h.respond(
		Array.from({ length: 300 }, () => ({ messages }: { messages: readonly Message[] }) => {
			const first = JSON.stringify(messages.find(({ role }) => role === "user"));
			if (!first.includes("no lane here")) return answer({ messages });
			const ran = messages.findLast(({ role }) => role === "toolResult");
			if (ran !== undefined) return fauxAssistantMessage(JSON.stringify(ran.content));
			const all = `try { ${code}; return "ran"; } catch (error) { return String(error); }`;
			return fauxAssistantMessage([fauxToolCall("codemode", { code: all })], { stopReason: "toolUse" });
		}) as never,
	);
	const { text } = await main<{ text: string }>(
		`return await tools.pi__subagents__tools__spawn(${JSON.stringify({ name: "nolane", task: "no lane here", tools, once: true })});`,
	);
	if (!holds) return assert.match(text, /ran/);
	assert.match(text, /Nothing was recorded.*blocked.*npm test.*which you don't have/);
	assert.equal(existsSync(seen), false);
	assert.deepEqual(await verdict(), before);
});

/** Change `n`, whose one stage runs "npm test" at commit `sha`. */
async function staged(name: string, sha: string, how: Partial<Stage>): Promise<string> {
	const stages = [
		{ name: "Suite", by: "anyone", commands: ["npm test"], onFail: "retry", ...how },
		{ name: "Done", by: "anyone", items: ["done"], waits: true, onFail: "retry" },
	];
	await main(`await ${T}workflow(${JSON.stringify({ swarm, propose: { name, stages, why: "So" } })}); return {};`);
	await asOwner(async (ctx) => {
		const ref = await ctx.get(SwarmKind.contract, { workspace: h.workspace, thing: swarm });
		await withTicks(ref, "decide")!.decideWorkflow({ name, version: 1, accept: true }, ctx);
	});
	const { n } = await main<ChangeView>(
		`return await ${T}change(${JSON.stringify({ swarm, title: name, workflow: name })});`,
	);
	await main(`await ${T}change(${JSON.stringify({ swarm, change: n, commit: sha })}); return {};`);
	return `await ${T}stage(${JSON.stringify({ swarm, change: n, stage: "Suite", commit: sha })});`;
}

it("gives a stage's commands the workers that fit the machine, marked heavy or not", async () => {
	const sha = commit("echo one failed; exit 4\n");
	for (const heavy of [true, false]) {
		rmSync(seen, { force: true });
		const { result } = await main<{ result: Evidence }>(
			`return ${await staged(heavy ? "Heavy" : "Plain", sha, { heavy })}`,
		);
		assert.deepEqual([result.pass, result.exitCode, result.commit], [false, 4, sha]);
		assert.match(result.output!, /one failed/);
		if (holds) limited();
		else assert.equal(given(), "");
	}
	await freed();
});

it("records a stage that ran out of time in the lane, and frees it", async () => {
	const sha = commit("echo begun; sleep 300\n");
	const { result } = await main<{ result: Evidence }>(
		`return ${await staged("Late", sha, { heavy: true, minutes: 1 })}`,
	);
	assert.deepEqual([result.pass, result.exitCode], [false, null]);
	assert.match(result.output!, /timed out after 60 seconds/);
	await freed();
});

it("frees the lane when a check is stopped, records nothing, and runs the next one", async () => {
	const before = await verdict();
	const slow = commit("sleep 300\n");
	waiting.push(check(slow));
	const asked = h.ask("go main", context).catch(() => {});
	for (let i = 0; i < 300 && !existsSync(seen); i++) await new Promise((done) => setTimeout(done, 100));
	assert.equal(existsSync(seen), true);
	const { durable } = await h.harness(context);
	await (await durable.conversation(conversationId(ROOT_CONVERSATION), context))!.abort(context);
	await asked;
	await freed();
	assert.deepEqual(await verdict(), before);
	assert.equal((await main<{ result: Verdict }>(check(commit("exit 0\n")))).result.pass, true);
});

it(
	"runs it with bash again in a project where a person turned that default off",
	{ skip: !holds && "needs LANE_ROAM with a Lane that holds suites back" },
	async () => {
		const { HeavyCommands } = await import(pathToFileURL(join(LANE!, "contract.ts")).href);
		const { person } = await owner(server, context);
		const pi = await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const workspace = await things.pi({}, ctx);
			const by = { kind: "person", person } as const;
			project = (await makeWorkspace(things, Project, { workspace, name: "App", input: { folder: dir }, by }, ctx))
				.workspace;
			return workspace;
		}, context);
		await asOwner(async (ctx) => {
			await withTicks(await ctx.get(Workspace, { workspace: pi }), "move")!.moveWorkspace(
				{ workspace: h.workspace, to: project },
				ctx,
			);
			const heavy = (await ctx.get(HeavyCommands, { project })) as unknown as {
				turn: (args: object, ctx: Call) => Promise<null>;
			};
			await heavy.turn({ id: "package-test", on: false }, ctx);
		});
		assert.equal((await main<{ result: Verdict }>(check(commit("exit 0\n")))).result.pass, true);
		assert.equal(given(), "");
	},
);
