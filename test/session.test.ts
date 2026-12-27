// The main flow in a real session worker on a real server, with the built-in subagents and the fake model: plan,
// approval by a person, start, work, merge, check, finish, cleanup, across a restart.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type IdOf,
	idOf,
	type PiRoamPrincipal,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type CodingToolsId, CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { SettingsKind, type SwarmId, SwarmKind, type SwarmState } from "../contract.ts";

type Decide = NonNullable<ReturnType<typeof decideOf>>;
type Call = Ctx<PiRoamPrincipal>;
const decideOf = (ref: SwarmRef) => withTicks(ref, "decide");
type SwarmRef = Awaited<ReturnType<typeof refOf>>;
const refOf = (ctx: Call, workspace: WorkspaceId, thing: SwarmId) => ctx.get(SwarmKind.contract, { workspace, thing });

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const T = "tools.beowulf__swarm__swarm__";

let server: TestServer;
let h: TestHarness;
let dir: string;
let gate: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-session-")));
	git(dir, "init", "-b", "main");
	git(dir, "config", "user.name", "T");
	git(dir, "config", "user.email", "t@example.com");
	writeFileSync(join(dir, "a.txt"), "one\n");
	git(dir, "add", ".");
	git(dir, "commit", "-m", "first");
	gate = realpathSync(mkdtempSync(join(tmpdir(), "swarm-gate-")));
	copyFileSync(join(ROOT, "test", "bash-gate.worker.ts"), join(gate, "worker.ts"));
	const manifest = {
		name: "beowulf.test-bash-gate",
		version: "1.0.0",
		title: "Gate",
		description: "A gate.",
		icon: "lock",
	};
	writeFileSync(join(gate, "plugin.json"), JSON.stringify(manifest));
	server = await testServer({ plugins: [ROOT, gate, TEST_MODEL_PROVIDER] }, context);
	const machine = await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		return (await until(thing, (id) => id !== "", within("This device", ctx))) as MachineId;
	}, context);
	h = await testHarness(
		server,
		{
			plugins: [ROOT, gate, ...["environments", "subagents", "tools"].map(builtInPlugin)],
			settings: "agent thing",
			location: { machine, folder: dir as FolderPath },
		},
		context,
	);
	h.respond(Array.from({ length: 300 }, () => answer) as never);
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
	for (const made of [dir, gate]) if (made) rmSync(made, { recursive: true, force: true });
});

type Script = { code: string; done: (result: { text: string; isError: boolean }) => void };
const waiting = new Map<string, Script[]>();
const running = new Map<string, Script>();

/** The fake model of every agent: runs the next script queued for it, else ends its turn. */
function answer({ messages }: { messages: readonly Message[] }) {
	const first = JSON.stringify(messages.find(({ role }) => role === "user"));
	const agent = /You are (\w+), a member of swarm/.exec(first)?.[1] ?? "main";
	const last = messages.findLast(({ role }) => role === "toolResult");
	const script = running.get(agent);
	if (script !== undefined && last?.role === "toolResult") {
		running.delete(agent);
		const text = last.content.map((part) => (part.type === "text" ? part.text : "")).join("");
		script.done({ text, isError: last.isError });
	}
	const next = waiting.get(agent)?.shift();
	if (next === undefined) return fauxAssistantMessage("done");
	running.set(agent, next);
	return fauxAssistantMessage([fauxToolCall("codemode", { code: next.code })], { stopReason: "toolUse" });
}

/** Queues `code` as `agent`'s next script; its value once it ran. */
async function queued<A>(agent: string, code: string): Promise<A> {
	const { text, isError } = await new Promise<Parameters<Script["done"]>[0]>((done) => {
		waiting.set(agent, [...(waiting.get(agent) ?? []), { code, done }]);
	});
	assert.equal(isError, false, text);
	const at = text.search(/[[{]/);
	return (at < 0 ? undefined : JSON.parse(text.slice(at))) as A;
}
async function main<A>(code: string): Promise<A> {
	const result = queued<A>("main", code);
	await h.ask("go", context);
	return result;
}
const refused = async (code: string) =>
	(await main<{ error: string }>(`try { ${code} } catch (error) { return { error: String(error) } }`)).error;

const asOwner = async (swarm: SwarmId, act: (decide: Decide, now: SwarmState, ctx: Call) => Promise<unknown>) => {
	const link = await server.client(await owner(server, context), context);
	await link.root(async (ctx) => {
		const ref = await refOf(ctx, h.workspace, swarm);
		await act(decideOf(ref)!, withTicks(ref, "read")!.swarm.value, ctx);
	}, context);
};
const read = (swarm: SwarmId) => main<SwarmState>(`return await ${T}read({ swarm: "${swarm}" })`);
const START = (swarm: SwarmId) => `const { spawns } = await ${T}start({ swarm: "${swarm}" });
for (const spawn of spawns) await tools.pi__subagents__tools__spawn(spawn);
return spawns;`;

let swarm: SwarmId;

/** A person turns the setting that swarms start without approval on or off. */
const setAuto = (auto: boolean) =>
	server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: SettingsKind.name });
		const id = (await until(thing, (now) => now !== "", within("the settings", ctx))) as IdOf<typeof SettingsKind>;
		const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
		const link = await server.client(await owner(server, context), context);
		await link.root(async (own) => {
			const ref = await own.get(SettingsKind.contract, { workspace, thing: id });
			await withTicks(ref, "edit")!.set({ auto }, own);
		}, context);
	}, context);

it("plans, and starts nobody before a person approved", async () => {
	const members = [
		{ name: "ann", brief: "Write ann.txt", worktree: true },
		{ name: "vera", brief: "Check ann.txt", verifier: true },
	];
	({ swarm } = await main<{ swarm: SwarmId }>(
		`const made = await ${T}plan(${JSON.stringify({ goal: "A file by ann", members })});
await ${T}tasks({ swarm: made.swarm, items: [{ id: "file", title: "Write ann.txt", owner: "ann" }] });
return made;`,
	));
	assert.match(await refused(START(swarm)), /approve/);
	assert.match(h.sections().get("swarm") ?? "", /You coordinate the swarm[\s\S]*"A file by ann", not approved/);
	assert.equal(existsSync(join(dir, ".pi")), false);
	await assert.rejects(
		asOwner(swarm, (decide, { revision }, ctx) => decide.approve({ revision: revision + 1 }, ctx)),
		/changed/,
	);
	await asOwner(swarm, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	assert.equal((await read(swarm)).approved, true);
});

it("starts the members as subagents, each in its worktree, once", async () => {
	const work = queued<{ output: string }>(
		"ann",
		`const ran = await tools.bash({ command: "pwd; echo hi > ann.txt; git add .; git commit -qm ann; git branch --show-current" });
await ${T}tasks({ swarm: "${swarm}", items: [{ id: "file", status: "done" }] });
return ran;`,
	);
	const spawns = await main<{ name: string }[]>(START(swarm));
	assert.deepEqual(
		spawns.map(({ name }) => name),
		["ann", "vera"],
	);
	const { output } = await work;
	const [folder, branch] = output.trim().split("\n");
	assert.match(folder!, new RegExp(`^${dir}/\\.pi/worktrees/swarm-\\w+/ann$`));
	assert.match(branch!, /^swarm\/\w+\/ann$/);
	assert.equal(existsSync(join(dir, "ann.txt")), false);
	assert.deepEqual(await main(START(swarm)), []);
});

it("keeps everything across a restart of the worker", async () => {
	await h.restart(context);
	const now = await read(swarm);
	assert.equal(now.approved, true);
	assert.equal(now.tasks[0]!.status, "done");
	assert.ok(now.members[0]!.branch);
	assert.deepEqual(await main(START(swarm)), []);
});

it("merges, takes the verifier's check, and refuses to finish without it", async () => {
	const merged = await main<{ commit: string; branch: string }>(`return await ${T}integrate({ swarm: "${swarm}" })`);
	assert.match(await refused(`await ${T}finish({ swarm: "${swarm}", summary: "x" })`), /no passed check/);
	const checked = queued<{ results: { result: { pass: boolean; exitCode?: number } }[] }>(
		"vera",
		`const results = [];
for (const command of ["exit 4", "grep hi ann.txt"])
	results.push(await ${T}check({ swarm: "${swarm}", task: "file", verdict: "pass", summary: "read it", commands: [command] }));
return { results };`,
	);
	await main('await tools.pi__subagents__tools__send({ to: "vera", message: "Check the merged commit" });');
	const { results } = await checked;
	assert.match(await refused(`await ${T}finish({ swarm: "${swarm}", summary: "x" })`), /check it without a task/);
	const whole = queued<{ result: { pass: boolean } }>(
		"vera",
		`return await ${T}check({ swarm: "${swarm}", verdict: "pass", summary: "all there", commands: ["grep hi ann.txt"] });`,
	);
	await main('await tools.pi__subagents__tools__send({ to: "vera", message: "Check the whole" });');
	assert.equal((await whole).result.pass, true);
	assert.deepEqual(
		results.map(({ result }) => [result.pass, result.exitCode]),
		[
			[false, 4],
			[true, undefined],
		],
	);
	const now = await read(swarm);
	assert.deepEqual([now.tasks[0]!.verdict!.sha, now.tasks[0]!.verdict!.by], [merged.commit, "vera"]);
	assert.equal(now.integration!.verdict!.pass, true);
	assert.equal(git(dir, "show", `${merged.branch}:ann.txt`), "hi");
});

const CHECK = (command: string) =>
	`await ${T}check({ swarm: "${swarm}", task: "file", verdict: "pass", summary: "read it", commands: ["${command}"] })`;
const checks = async () => {
	const { tasks, integration } = await read(swarm);
	return { tasks, integration };
};

it("records nothing when a plugin blocks bash", async () => {
	const before = await checks();
	assert.match(await refused(CHECK("exit 4 # gated")), /Nothing was recorded.*the test gate says no/);
	assert.deepEqual(await checks(), before);
	assert.doesNotMatch(git(dir, "worktree", "list"), /_check-/);
});

it("records nothing for a subagent without bash", async () => {
	const before = await checks();
	const { text } = await main<{ text: string }>(
		`return await tools.pi__subagents__tools__spawn({ name: "nobash", task: "You are nobash, a member of swarm", tools: ["codemode", "beowulf__swarm__swarm"], wait: true });`,
	);
	assert.equal(text, "done");
	const tried = queued<{ bash: boolean; error: string }>(
		"nobash",
		`try { ${CHECK("exit 4")} } catch (error) { return { bash: "bash" in tools, error: String(error) } }`,
	);
	await main('await tools.pi__subagents__tools__send({ to: "nobash", message: "Check" });');
	const { bash, error } = await tried;
	assert.equal(bash, false);
	assert.match(error, /Nothing was recorded.*bash is not available/);
	assert.deepEqual(await checks(), before);
});

it("records nothing where bash is switched off", async () => {
	const before = await checks();
	const turn = (on: boolean) =>
		server.host.root(async (ctx) => {
			const { thing } = await ctx.get(OneThing, { kind: CodingToolsKind.name });
			const id = (await until(thing, (now) => now !== "", within("the coding tools", ctx))) as CodingToolsId;
			const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
			const link = await server.client(await owner(server, context), context);
			await link.root(async (own) => {
				const ref = await own.get(CodingToolsKind.contract, { workspace, thing: id });
				await withTicks(ref, "edit")!.switchTool({ tool: "bash", on }, own);
			}, context);
		}, context);
	await turn(false);
	try {
		assert.match(await refused(CHECK("exit 4")), /Nothing was recorded.*bash/);
	} finally {
		await turn(true);
	}
	assert.deepEqual(await checks(), before);
});

it("lets a member set only its own tasks", async () => {
	const tried = queued<{ error: string }>(
		"vera",
		`await ${T}note({ swarm: "${swarm}", text: "@Ann looks good, @coordinator" });
try { await ${T}tasks({ swarm: "${swarm}", items: [{ id: "file", status: "open" }] }) } catch (error) { return { error: String(error) } }`,
	);
	await main('await tools.pi__subagents__tools__send({ to: "vera", message: "Try" });');
	assert.match((await tried).error, /your own tasks/);
});

it("takes the approval back on a stop, also when a member can't be stopped", async () => {
	// The server reaches a worker of its own here, which has no members: `e2e.test.ts` stops real ones.
	await assert.rejects(
		asOwner(swarm, (decide, _now, ctx) => decide.stop({ conversations: [] }, ctx)),
		/no conversation/,
	);
	assert.equal((await read(swarm)).approved, false);
});

it("finishes, cleans up, and the coordinator's section goes", async () => {
	const { removed, kept } = await main<{ removed: string[]; kept: string[] }>(
		`await ${T}finish({ swarm: "${swarm}", summary: "ann.txt is there" });
return await ${T}cleanup({ swarm: "${swarm}" });`,
	);
	assert.deepEqual(kept, []);
	assert.equal(removed.length, 3);
	const { notes, integration } = await read(swarm);
	const at = integration!.sha.slice(0, 7);
	assert.deepEqual(
		notes.map(({ n, by, to, text }) => [n, by, to.join(), text]),
		[
			[1, "coordinator", "ann", "Write ann.txt"],
			[2, "coordinator", "vera", "Check ann.txt"],
			[3, "coordinator", "", `Merged into ${integration!.branch} at ${at}`],
			[4, "vera", "ann", `Check of file failed at ${at}: $ exit 4`],
			[
				5,
				"vera",
				"ann",
				`Check of file passed at ${at}: read it. The merged commit as a whole still needs its own check, without a task`,
			],
			[6, "vera", "coordinator", `Check of the merged commit passed at ${at}: all there`],
			[7, "vera", "coordinator,ann", "@Ann looks good, @coordinator"],
			[8, "coordinator", "", "Finished: ann.txt is there"],
		],
	);
	assert.equal(git(dir, "worktree", "list").split("\n").length, 1);
	assert.match(git(dir, "branch", "--list", "swarm/*"), /^swarm\/\w+\/integration$/);
	await assert.rejects(
		asOwner(swarm, (decide, _now, ctx) => decide.stop({ conversations: [] }, ctx)),
		/finished/,
	);
	await main("return []");
	assert.equal(h.sections().get("swarm"), undefined);
	assert.deepEqual(h.errors, []);
});

it("cleans up a worktree that a start cut off right after making it left locked, and nobody else's", async () => {
	const names = ["cut", "cut-dirty", "cut-gone", "theirs", "locked", "switched"];
	const plan = {
		goal: "Cut off",
		members: [
			...names.map((name) => ({ name, brief: "Work", worktree: true })),
			{ name: "vic", brief: "Check", verifier: true },
		],
	};
	const { swarm: cut } = await main<{ swarm: SwarmId }>(`return await ${T}plan(${JSON.stringify(plan)})`);
	const short = cut.slice(-8);
	const tree = (name: string, of = short) => join(dir, ".pi/worktrees", `swarm-${of}`, name);
	const add = (name: string, lock?: string, of = short) => {
		const locked = lock === undefined ? [] : ["--lock", "--reason", lock];
		git(dir, "worktree", "add", "-q", ...locked, "-b", `swarm/${of}/${name}`, tree(name, of));
	};
	// As git leaves them when the worker ends before the unlock.
	for (const name of ["cut", "cut-dirty", "cut-gone", "switched"]) add(name, `swarm start ${name}`);
	writeFileSync(join(tree("cut-dirty"), "new.txt"), "x");
	rmSync(tree("cut-gone"), { recursive: true });
	// Made by others: in this swarm's folder, in another swarm's, and one that someone took for a branch of their own.
	add("theirs");
	add("locked", "mine");
	add("cut", "swarm start other", "other");
	git(tree("switched"), "switch", "-q", "-c", "own");
	const away = join(dir, ".pi/worktrees/away");
	git(dir, "worktree", "add", "-q", "--lock", "--reason", "swarm start away", "-b", `swarm/${short}/away`, away);
	const left = () => names.filter((name) => existsSync(tree(name)));
	const cleanup = `return await ${T}cleanup({ swarm: "${cut}" })`;

	assert.deepEqual(await main(cleanup), { removed: [], kept: [] }, "a start may still go on with them");
	const others = `await ${T}cleanup({ swarm: "${cut}", members: ["vic"] })`;
	const { some, all } = await main<Record<"some" | "all", { removed: string[]; kept: string[] }>>(
		`await ${T}finish({ swarm: "${cut}", summary: "Not needed" });
		return { some: ${others}, all: await ${T}cleanup({ swarm: "${cut}" }) };`,
	);
	assert.deepEqual(some, { removed: [], kept: [] });
	const { removed, kept } = all;
	assert.deepEqual(left(), ["cut-dirty", "theirs", "locked", "switched"]);
	assert.ok(existsSync(tree("cut", "other")));
	assert.ok(existsSync(away));
	assert.deepEqual(
		removed.sort(),
		[tree("cut"), tree("cut-gone"), `swarm/${short}/cut`, `swarm/${short}/cut-gone`].sort(),
	);
	assert.match(kept.join("\n"), /cut-dirty: it has uncommitted files/);

	rmSync(join(tree("cut-dirty"), "new.txt"));
	assert.deepEqual((await main<{ kept: string[] }>(cleanup)).kept, []);
	assert.deepEqual(left(), ["theirs", "locked", "switched"]);
	assert.deepEqual(h.errors, []);
});

it("starts without a person only while one allows it, and never past a stop", async () => {
	const plan = (goal: string, of?: SwarmId) =>
		main<{ swarm: SwarmId; approved: boolean }>(
			`return await ${T}plan(${JSON.stringify({
				goal,
				members: [{ name: "zoe", brief: "Check it", verifier: true }],
				...(of === undefined ? {} : { swarm: of }),
			})})`,
		);
	const first = await plan("Off by default");
	assert.equal(first.approved, false);

	await setAuto(true);
	const second = await plan("Behind one that waits");
	assert.equal(second.approved, false);
	await asOwner(first.swarm, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	assert.equal((await plan("Behind one that waits", second.swarm)).approved, true);
	const third = await plan("By itself");
	assert.equal(third.approved, true);
	assert.match((await read(third.swarm)).notes[0]!.text, /without a person/);
	assert.equal((await main<unknown[]>(`return (await ${T}start({ swarm: "${third.swarm}" })).spawns`)).length, 1);

	await asOwner(third.swarm, (decide, _now, ctx) => decide.stop({ conversations: [] }, ctx));
	assert.equal((await plan("Again", third.swarm)).approved, false);
	assert.equal((await plan("Around the stop")).approved, false);
	assert.match(await refused(START(third.swarm)), /approve/);
	assert.deepEqual(h.errors, []);
});

it("starts plans made at the same moment without a person, but none behind one that waits", async () => {
	const members = [{ name: "vera", brief: "Check", verifier: true }];
	const PLANS = `const plan = async (goal) => (await ${T}plan({ goal, members: ${JSON.stringify(members)} })).approved;`;
	const rows = await server.host.root(async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace: h.workspace, kind: SwarmKind.name, from: "" });
		return (await until(list, () => true, ctx)).rows;
	}, context);
	for (const row of rows)
		await asOwner(idOf(SwarmKind, row)!, async (decide, { revision, approved, finished }, ctx) => {
			if (!approved && finished === undefined) await decide.approve({ revision }, ctx);
		});
	await main("return []");
	const all = await main<boolean[]>(`${PLANS}
return [...(await Promise.all([plan("One"), plan("Two"), plan("Three")])), await plan("Four")];`);
	assert.deepEqual(all, [true, true, true, true]);
	await setAuto(false);
	assert.deepEqual(await main(`${PLANS} return [await plan("Waits")];`), [false]);
	await setAuto(true);
	assert.deepEqual(await main(`${PLANS} return await Promise.all([plan("Five"), plan("Six")]);`), [false, false]);
});

it("starts nobody on a plan that changed during the start, leaves nothing behind, and starts the new one", async () => {
	await setAuto(false);
	const vera = { name: "vera-two", brief: "Check", verifier: true };
	const planned = (brief: string) => ({
		goal: "G",
		members: [{ name: "eve", brief, level: "hard" as const, worktree: true }, vera],
	});
	const { swarm: raced } = await main<{ swarm: SwarmId }>(
		`return await ${T}plan(${JSON.stringify(planned("OLD brief"))})`,
	);
	await asOwner(raced, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	const trees = () => git(dir, "worktree", "list");
	const branches = () => git(dir, "branch", "--list", "swarm/*/eve");
	const before = trees();

	// No Utils here, so the start looks for the level's model for two seconds.
	const starting = refused(`return await ${T}start({ swarm: "${raced}" })`);
	await new Promise((resolve) => setTimeout(resolve, 700));
	await asOwner(raced, (decide, { revision }, ctx) => decide.edit({ revision, plan: planned("NEW brief") }, ctx));
	await asOwner(raced, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	assert.match(await starting, /plan changed/);
	const now = await read(raced);
	assert.deepEqual([now.members[0]!.brief, now.members.some(({ started }) => started)], ["NEW brief", false]);
	assert.deepEqual([trees(), branches()], [before, ""]);

	const { spawns } = await main<{ spawns: { task: string }[] }>(`return await ${T}start({ swarm: "${raced}" })`);
	assert.match(spawns[0]!.task, /NEW brief/);
	assert.match(branches(), /eve/);
});

it("takes away only what a refused start made itself, and nothing that was worked in since", async () => {
	await setAuto(false);
	const names = ["fresh", "had-branch", "had-tree", "got-file", "got-commit"];
	const planned = (brief: string) => ({
		goal: "G",
		members: [
			...names.map((name) => ({ name, brief, level: "hard" as const, worktree: true })),
			{ name: "vera-three", brief: "Check", verifier: true },
		],
	});
	const { swarm: raced } = await main<{ swarm: SwarmId }>(
		`return await ${T}plan(${JSON.stringify(planned("OLD brief"))})`,
	);
	await asOwner(raced, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	const short = raced.slice(-8);
	const tree = (name: string) => join(dir, ".pi/worktrees", `swarm-${short}`, name);
	git(dir, "branch", `swarm/${short}/had-branch`);
	git(dir, "worktree", "add", "-b", `swarm/${short}/had-tree`, tree("had-tree"));
	// Someone at work in a worktree as soon as git made it.
	const hook = join(dir, ".git/hooks/post-checkout");
	mkdirSync(join(dir, ".git/hooks"), { recursive: true });
	writeFileSync(
		hook,
		`#!/bin/sh
case "$PWD" in
*/got-file) echo x > since.txt ;;
*/got-commit) git -c user.name=T -c user.email=t@example.com commit -q --allow-empty -m since ;;
esac
`,
		{ mode: 0o755 },
	);
	try {
		// No Utils here, so the start looks for the level's model for two seconds.
		const starting = refused(`return await ${T}start({ swarm: "${raced}" })`);
		await new Promise((resolve) => setTimeout(resolve, 700));
		await asOwner(raced, (decide, { revision }, ctx) => decide.edit({ revision, plan: planned("NEW brief") }, ctx));
		await asOwner(raced, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
		assert.match(await starting, /plan changed/);
	} finally {
		rmSync(hook);
	}
	const branches = git(dir, "branch", "--list", "--format=%(refname:lstrip=4)", `swarm/${short}/*`).split("\n");
	assert.deepEqual(
		names.map((name) => [name, existsSync(tree(name)), branches.includes(name)]),
		[
			["fresh", false, false],
			["had-branch", false, true],
			["had-tree", true, true],
			["got-file", true, true],
			["got-commit", true, true],
		],
	);

	const { spawns } = await main<{ spawns: { task: string }[] }>(`return await ${T}start({ swarm: "${raced}" })`);
	assert.equal(spawns.length, names.length + 1);
	assert.ok(names.every((name) => existsSync(tree(name))));
});

it("starts no member after a stop until a person approves again, and holds nobody else back", async () => {
	await setAuto(false);
	const plan = (...names: string[]) =>
		main<{ swarm: SwarmId }>(
			`return await ${T}plan(${JSON.stringify({
				goal: "G",
				members: names.map((name, index) => ({ name, brief: "Work", ...(index === 0 ? { verifier: true } : {}) })),
			})})`,
		);
	const approve = (id: SwarmId) => asOwner(id, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	const { swarm: stopped } = await plan("una", "ulf");
	const { swarm: other } = await plan("oda");
	for (const id of [stopped, other]) {
		await approve(id);
		await main(`return (await ${T}start({ swarm: "${id}" })).spawns`);
	}
	const spawn = (name: string) => `await tools.pi__subagents__tools__spawn({ name: "${name}", task: "Work" });`;
	await main(spawn("una"));
	// The server reaches a worker of its own here, which has no members.
	await asOwner(stopped, (decide, _now, ctx) => decide.stop({ conversations: [] }, ctx)).catch(() => {});

	assert.match(await refused(spawn("ulf")), /isn't approved any more.*approves it again on the board/s);
	await main(spawn("oda") + spawn("nobody-s"));
	await main('await tools.pi__subagents__tools__send({ to: "una", message: "Still there?" });');

	await approve(stopped);
	const left = await main<{ name: string }[]>(START(stopped));
	assert.deepEqual(
		left.map(({ name }) => name),
		["ulf"],
	);
	assert.deepEqual(h.errors, []);
});

it("leaves no worktree behind when a later member's can't be made", async () => {
	const members = [
		...["first", "second"].map((name) => ({ name, brief: "Work", worktree: true })),
		{ name: "vic-two", brief: "Check", verifier: true },
	];
	const { swarm: half } = await main<{ swarm: SwarmId }>(
		`return await ${T}plan(${JSON.stringify({ goal: "G", members })})`,
	);
	await asOwner(half, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	const folder = join(dir, ".pi/worktrees", `swarm-${half.slice(-8)}`);
	mkdirSync(join(folder, "second"), { recursive: true });
	assert.match(await refused(`return await ${T}start({ swarm: "${half}" })`), /in the way/);
	assert.equal(existsSync(join(folder, "first")), false);
	assert.equal(git(dir, "branch", "--list", `swarm/${half.slice(-8)}/*`), "");
	rmSync(join(folder, "second"), { recursive: true });
	assert.equal((await main<unknown[]>(`return (await ${T}start({ swarm: "${half}" })).spawns`)).length, 3);
});

it("keeps the worktree of a member that still works", async () => {
	const members = [
		{ name: "wes", brief: "Work", worktree: true },
		{ name: "vic-three", brief: "Check", verifier: true },
	];
	const { swarm: busy } = await main<{ swarm: SwarmId }>(
		`return await ${T}plan(${JSON.stringify({ goal: "G", members })})`,
	);
	await asOwner(busy, (decide, { revision }, ctx) => decide.approve({ revision }, ctx));
	const go = join(dir, ".git/go");
	const works = queued("wes", `await tools.bash({ command: "until [ -e '${go}' ]; do sleep 0.1; done" }); return {};`);
	await main(START(busy));
	const cleanup = `return await ${T}cleanup({ swarm: "${busy}" })`;
	assert.match((await main<{ kept: string[] }>(cleanup)).kept.join(), /wes still works/);
	writeFileSync(go, "");
	await works;
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.deepEqual((await main<{ kept: string[] }>(cleanup)).kept, []);
});
