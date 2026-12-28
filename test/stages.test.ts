// Changes through their workflow in a real session worker, with git and a local bare repository as the remote.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type PiRoamPrincipal,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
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
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { type ChangeView, type Evidence, type FlowView, type Stage, type SwarmId, SwarmKind } from "../contract.ts";
import { seenOf } from "./seen.ts";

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
let lane: string;
let remote: string;
let log: string;
/** The person's global git settings. */
let settings: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-stages-")));
	git(dir, "init", "-b", "main");
	git(dir, "config", "user.name", "T");
	git(dir, "config", "user.email", "t@example.com");
	writeFileSync(join(dir, "a.txt"), "one\n");
	git(dir, "add", ".");
	git(dir, "commit", "-m", "first");
	settings = join(realpathSync(mkdtempSync(join(tmpdir(), "swarm-global-"))), "config");
	writeFileSync(settings, "[user]\n\tname = T\n\temail = t@example.com\n");
	process.env.GIT_CONFIG_GLOBAL = settings;
	remote = realpathSync(mkdtempSync(join(tmpdir(), "swarm-remote-")));
	git(remote, "init", "--bare", "-b", "main");
	git(dir, "remote", "add", "origin", remote);
	git(dir, "push", "origin", "main");
	log = join(remote, "swarm-lane.log");
	process.env.SWARM_TEST_LANE = log;
	lane = realpathSync(mkdtempSync(join(tmpdir(), "swarm-lane-")));
	copyFileSync(join(ROOT, "test", "lane.worker.ts"), join(lane, "worker.ts"));
	const manifest = {
		name: "beowulf.test-lane",
		version: "1.0.0",
		title: "Lane",
		description: "A lane.",
		icon: "build",
	};
	writeFileSync(join(lane, "plugin.json"), JSON.stringify(manifest));
	server = await testServer({ plugins: [ROOT, lane, TEST_MODEL_PROVIDER] }, context);
	const machine = await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		return (await until(thing, (id) => id !== "", within("This device", ctx))) as MachineId;
	}, context);
	h = await testHarness(
		server,
		{
			plugins: [ROOT, lane, ...["environments", "subagents", "tools"].map(builtInPlugin)],
			settings: "agent thing",
			location: { machine, folder: dir as FolderPath },
		},
		context,
	);
	h.respond(Array.from({ length: 1000 }, () => answer) as never);
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
	for (const made of [dir, lane, remote]) if (made) rmSync(made, { recursive: true, force: true });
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

type Done = { result: Evidence; change: ChangeView };
let swarm: SwarmId;

const asOwner = async <A>(act: (decide: Decide, flow: () => FlowView, ctx: Call) => Promise<A>): Promise<A> => {
	const link = await server.client(await owner(server, context), context);
	return link.root(async (ctx) => {
		const ref = await refOf(ctx, h.workspace, swarm);
		const { flow } = withTicks(ref, "read")!;
		return act(decideOf(ref)!, () => flow.value, ctx);
	}, context);
};
const decide = (
	change: number,
	stage: string,
	commit: string,
	decision: "approved" | "sentBack" | "goOn" | "arrived" = "approved",
) =>
	asOwner((to, flow, ctx) => {
		const { evidence, folder, commits, stages, lost = [] } = flow().changes.find(({ n }) => n === change)!;
		const { commands = [], branch } = stages.find(({ name }) => name === stage)!;
		const { pushes, settings } = commits.at(-1)!;
		const what = { folder, pushes, settings, commands, ...(branch && { branch }) };
		const shown = { seen: evidence.at(-1)?.n ?? 0, lost: lost.map(({ run }) => run), ...what };
		return to.decideStage({ change, stage, commit, ...shown, decision }, ctx);
	});
/** Has a member run `code`; its answer. */
async function member<A>(name: string, code: string): Promise<A> {
	const result = queued<A>(name, code);
	await main(`await tools.pi__subagents__tools__send({ to: "${name}", message: "Go on" });`);
	return result;
}
const stage = (change: number, name: string, commit: string, answers?: Evidence["answers"]) =>
	`return await ${T}stage(${JSON.stringify({ swarm, change, stage: name, commit, ...(answers && { answers }) })});`;
const change = (args: object) => `return await ${T}change(${JSON.stringify({ swarm, ...args })});`;
/** Ann commits `text` on her branch from the remote's main, submits it and answers for herself; its commit. */
async function submitted(n: number, file: string, text: string): Promise<string> {
	const { commits } = await member<ChangeView>(
		"ann",
		`await tools.bash({ command: "git checkout -q --detach origin/main && echo '${text}' > ${file} && git add . && git commit -qm '${text}'" });
${change({ change: n, commit: "HEAD" })}`,
	);
	const { sha } = commits.at(-1)!;
	await member("ann", stage(n, "Self-check", sha, [{ item: "narrow", answer: "n/a", note: "no page" }]));
	return sha;
}
const judged = (n: number, sha: string) =>
	member<Done>("vera", stage(n, "Judge", sha.slice(0, 9), [{ item: "one change", answer: "pass" }]));
const head = () => git(remote, "rev-parse", "main");

const STAGES: Stage[] = [
	{ name: "Self-check", by: "maker", items: ["narrow"], onFail: "fix" },
	{ name: "Judge", by: "judge", items: ["one change"], onFail: "fix" },
	{ name: "Suite", by: "anyone", commands: ["! grep -r broken *.txt"], heavy: true, minutes: 2, onFail: "fix" },
	{
		...{ name: "Push", by: "anyone", commands: ["git push -q origin HEAD:main"] },
		...{ waits: true, approval: true, onFail: "retry" },
	},
	{ name: "Load", by: "coordinator", items: ["loaded"], approval: true, onFail: "retry" },
];

it("opens no change before a person accepted the workflow an agent proposed", async () => {
	const members = [
		{ name: "ann", brief: "Write", worktree: true },
		{ name: "vera", brief: "Check", verifier: true },
	];
	swarm = (await main<{ swarm: SwarmId }>(`return await ${T}plan(${JSON.stringify({ goal: "G", members })})`)).swarm;
	await asOwner((to, _flow, ctx) => to.approve({ revision: 1 }, ctx));
	await main(`const { spawns } = await ${T}start({ swarm: "${swarm}" });
for (const spawn of spawns) await tools.pi__subagents__tools__spawn(spawn);
return spawns;`);
	assert.match(await refused(change({ title: "Early" })), /No workflow is accepted yet/);
	const propose = { name: "Release", stages: STAGES, why: "So" };
	const { workflows } = await main<FlowView>(`return await ${T}workflow(${JSON.stringify({ swarm, propose })})`);
	assert.equal(workflows[0]!.status, "proposed");
	assert.match(await refused(change({ title: "Early" })), /No workflow is accepted yet/);
	await asOwner((to, _flow, ctx) => to.decideWorkflow({ name: "Release", version: 1, accept: true }, ctx));
});

it("takes a change from a commit to the push and the load, across a restart after the approval", async () => {
	const opened = await main<ChangeView>(change({ title: "First" }));
	assert.deepEqual([opened.n, opened.folder, opened.needs], [1, dir, "commit"]);
	const sha = await submitted(1, "a.txt", "two");
	assert.match(await refused(stage(1, "Suite", sha)), /is at stage "Judge"/);
	const { change: after } = await judged(1, sha);
	assert.deepEqual([after.needs, after.commits[0]!.lines, after.commits[0]!.by], ["stage", 2, "ann"]);
	const suite = await main<Done>(stage(1, "Suite", sha));
	assert.deepEqual([suite.result.pass, suite.change.needs], [true, "approval"]);
	assert.match(await refused(stage(1, "Push", sha)), /waits for a person's approval/);
	assert.notEqual(head(), sha);
	await decide(1, "Push", sha);
	await h.restart(context);
	const pushed = await main<Done>(stage(1, "Push", sha));
	assert.deepEqual([pushed.result.pass, head()], [true, sha]);
	await decide(1, "Load", sha);
	const loaded = await main<Done>(stage(1, "Load", sha, [{ item: "loaded", answer: "pass" }]));
	assert.equal(loaded.change.status, "done");
	assert.match(git(dir, "worktree", "list"), /^(?!.*_check-)/s);
	assert.equal(git(dir, "rev-parse", "main") === sha, false, "the person's branch is not touched");
});

it("needs a new commit after a failing command, and a new approval for it", async () => {
	git(dir, "fetch", "-q");
	await main(change({ title: "Second" }));
	const bad = await submitted(2, "b.txt", "broken");
	await judged(2, bad);
	const failed = await main<Done>(stage(2, "Suite", bad));
	assert.deepEqual([failed.result.pass, failed.result.exitCode, failed.change.needs], [false, 1, "fix"]);
	assert.match(failed.result.output!, /broken/);
	const good = await submitted(2, "b.txt", "whole");
	await judged(2, good);
	await main(stage(2, "Suite", good));
	await decide(2, "Push", good);
	const newer = await submitted(2, "b.txt", "whole again");
	assert.match(await refused(stage(2, "Push", good)), new RegExp(`is at ${newer.slice(0, 7)} now`));
	assert.match(await refused(stage(2, "Push", newer)), /is at stage "Judge"/);
	assert.match(await refused(change({ change: 2, commit: good })), /make a new commit, an empty one will do/);
	assert.notEqual(head(), good);
});

it("lets one change finish while another waits, and pushes none before what it waits for", async () => {
	await main(change({ title: "Third" }));
	await main(change({ title: "Fourth", after: [2] }));
	const [third, fourth] = [await submitted(3, "c.txt", "three"), await submitted(4, "d.txt", "four")];
	for (const [n, sha] of [
		[3, third],
		[4, fourth],
	] as const) {
		await judged(n, sha);
		await main(stage(n, "Suite", sha));
	}
	assert.match(await refused(stage(4, "Push", fourth)), /waits for other changes/);
	await assert.rejects(decide(4, "Push", fourth), /doesn't wait for that/);
	await decide(3, "Push", third);
	assert.equal((await main<Done>(stage(3, "Push", third))).result.pass, true);
	const { changes } = await main<FlowView>(`return await ${T}workflow({ swarm: "${swarm}" })`);
	assert.deepEqual(
		changes.map(({ n }) => n),
		[2, 3, 4, 1],
	);
	assert.deepEqual(changes.find(({ n }) => n === 4)!.blockers, [2]);
	// The remote went on: git refuses, and the same commit may try again.
	await main(change({ change: 4, after: [] }));
	await decide(4, "Push", fourth);
	const late = await main<Done>(stage(4, "Push", fourth));
	assert.deepEqual([late.result.pass, late.change.needs, head()], [false, "stage", third]);
});

it("ends the commands and records nothing when a person stops the swarm", async () => {
	const started = join(remote, "started");
	const slow = [{ ...STAGES[2]!, commands: [`touch '${started}'; sleep 30`] }, STAGES[3]!];
	await main(
		`return await ${T}workflow(${JSON.stringify({ swarm, propose: { name: "Slow", stages: slow, why: "So" } })})`,
	);
	await asOwner((to, _flow, ctx) => to.decideWorkflow({ name: "Slow", version: 1, accept: true }, ctx));
	await main(change({ title: "Fifth", workflow: "Slow" }));
	const { commits } = await main<ChangeView>(change({ change: 5, commit: "HEAD" }));
	const running = refused(stage(5, "Suite", commits[0]!.sha));
	for (let i = 0; i < 150 && !existsSync(started); i++) await new Promise((done) => setTimeout(done, 100));
	assert.equal(existsSync(started), true);
	const since = Date.now();
	await asOwner(async (to, flow, ctx) => {
		const row = flow().changes.find(({ n }) => n === 5)!.run;
		assert.deepEqual([row?.started, row?.heavy, row?.lane, row?.ahead], [true, true, false, 0]);
		// The server knows no conversations of this harness, so it can't stop the members; the approval is gone all the same.
		await to.stop({ conversations: [] }, ctx).catch(() => {});
	});
	assert.match(await running, /Nothing was recorded. A person stopped the swarm/);
	assert.ok(Date.now() - since < 15_000);
	await asOwner(async (to, flow, ctx) => {
		const five = flow().changes.find(({ n }) => n === 5)!;
		assert.deepEqual([five.evidence.length, five.run], [0, undefined]);
		await to.approve({ revision: 2 }, ctx);
	});
});

it("runs one heavy command at a time, without the Lane plugin", async () => {
	const busy = join(remote, "busy");
	const alone = [`[ ! -e '${busy}' ] && touch '${busy}' && sleep 2 && rm '${busy}'`];
	const stages = [{ ...STAGES[2]!, commands: alone }, STAGES[3]!];
	await main(`return await ${T}workflow(${JSON.stringify({ swarm, propose: { name: "Alone", stages, why: "So" } })})`);
	await asOwner((to, _flow, ctx) => to.decideWorkflow({ name: "Alone", version: 1, accept: true }, ctx));
	await main(change({ change: 5, drop: true }));
	const both: string[] = [];
	for (const n of [6, 7]) {
		await main(change({ title: `Change ${n}`, workflow: "Alone" }));
		const { commits } = await main<ChangeView>(change({ change: n, commit: "HEAD" }));
		both.push(`${T}stage(${JSON.stringify({ swarm, change: n, stage: "Suite", commit: commits[0]!.sha })})`);
	}
	const seen = new Set<number>();
	let over = false;
	const watching = asOwner(async (_to, flow) => {
		while (!over) {
			for (const { run } of flow().changes) if (run !== undefined) seen.add(run.ahead);
			await new Promise((done) => setTimeout(done, 50));
		}
	});
	const done = await main<Done[]>(`return await Promise.all([${both.join(", ")}])`);
	over = true;
	await watching;
	assert.deepEqual(
		done.map(({ result }) => result.pass),
		[true, true],
	);
	assert.deepEqual([...seen].sort(), [0, 1]);
	for (const n of [6, 7]) await main(change({ change: n, drop: true }));
});

it("pushes nowhere but where the approval said, also when that changes at the last moment", async () => {
	const other = realpathSync(mkdtempSync(join(tmpdir(), "swarm-remote-")));
	git(other, "init", "--bare", "-b", "main");
	const url = (to: string) => git(dir, "remote", "set-url", "origin", to);
	const before = head();
	const sneaky = [`git remote set-url --push origin '${other}'`, "git push -q origin HEAD:main"];
	for (const [name, commands] of [
		["Plain", STAGES[3]!.commands!],
		["Sneaky", sneaky],
	] as const) {
		const propose = { name, stages: [{ ...STAGES[3]!, commands: [...commands] }], why: "So" };
		await main(`return await ${T}workflow(${JSON.stringify({ swarm, propose })})`);
		await asOwner((to, _flow, ctx) => to.decideWorkflow({ name, version: 1, accept: true }, ctx));
		const { n } = await main<ChangeView>(change({ title: name, workflow: name }));
		const made = await member<ChangeView>(
			"ann",
			`await tools.bash({ command: "git checkout -q --detach origin/main && git commit -q --allow-empty -m ${name}" });
${change({ change: n, commit: "HEAD" })}`,
		);
		const { sha, pushes } = made.commits.at(-1)!;
		assert.deepEqual(
			pushes.map(({ address }) => address),
			[remote],
		);
		await decide(n, "Push", sha);
		if (name === "Plain") url(other);
		assert.match(await refused(stage(n, "Push", sha)), new RegExp(`would push to ${other} now`));
		url(remote);
		assert.deepEqual([head(), git(other, "for-each-ref")], [before, ""]);
		// The first command of a push ran in the second one.
		if (name === "Sneaky") assert.match(await refused(change({ change: n, drop: true })), /only a person drops it/);
		await dropped(n);
	}
	rmSync(other, { recursive: true });
});

it(
	"ends commands that run out of time, with all they started, says so and frees the line",
	{ timeout: 110_000 },
	async () => {
		const child = join(remote, "child");
		const next = join(remote, "next");
		const heavy = (command: string, minutes: number) => [{ ...STAGES[2]!, commands: [command], minutes }, STAGES[3]!];
		const late = heavy(`(sleep 300; true) & echo $! > '${child}'; echo begun; sleep 300`, 1);
		const ready: string[] = [];
		for (const [name, stages, n] of [
			["Late", late, 10],
			["Next", heavy(`touch '${next}'`, 1), 11],
		] as const) {
			await main(`return await ${T}workflow(${JSON.stringify({ swarm, propose: { name, stages, why: "So" } })})`);
			await asOwner((to, _flow, ctx) => to.decideWorkflow({ name, version: 1, accept: true }, ctx));
			await main(change({ title: name, workflow: name }));
			// Each its own: one that ran out of time in the first is not taken in the second.
			git(dir, "commit", "-q", "--allow-empty", "-m", name);
			const { commits } = await main<ChangeView>(change({ change: n, commit: "HEAD" }));
			ready.push(`${T}stage(${JSON.stringify({ swarm, change: n, stage: "Suite", commit: commits[0]!.sha })})`);
		}
		const alive = (pid: number) => {
			try {
				return process.kill(pid, 0);
			} catch {
				return false;
			}
		};
		const since = Date.now();
		const both = main<Done[]>(`const late = ${ready[0]};
await tools.bash({ command: "while [ ! -e '${child}' ]; do sleep 0.1; done" });
return await Promise.all([late, ${ready[1]}]);`);
		for (let i = 0; i < 300 && !existsSync(child); i++) await new Promise((done) => setTimeout(done, 100));
		const pid = Number(readFileSync(child, "utf8"));
		assert.equal(alive(pid), true);
		await new Promise((done) => setTimeout(done, 3000));
		assert.equal(existsSync(next), false);
		const [first, second] = await both;
		assert.ok(Date.now() - since > 59_000);
		assert.deepEqual([first!.result.pass, first!.result.exitCode, first!.change.needs], [false, null, "fix"]);
		assert.match(first!.result.output!, /timed out after 60 seconds/);
		assert.equal(alive(pid), false);
		assert.deepEqual([second!.result.pass, existsSync(next)], [true, true]);
		assert.doesNotMatch(git(dir, "worktree", "list"), /_check-/);
		for (const n of [10, 11]) await main(change({ change: n, drop: true }));
	},
);

it("goes through the Lane plugin for heavy commands where that is there, and only for those", async () => {
	assert.equal(existsSync(log), false);
	writeFileSync(log, "");
	await h.restart(context);
	const sha = await submitted(2, "b.txt", "once more");
	await judged(2, sha);
	const { result } = await main<Done>(stage(2, "Suite", sha));
	assert.equal(result.pass, true);
	assert.equal(readFileSync(log, "utf8"), "120\n");
	await decide(2, "Push", sha);
	await main(stage(2, "Push", sha));
	assert.equal(readFileSync(log, "utf8"), "120\n");
});

/** Has a person accept workflow `name`. */
async function accepted(name: string, stages: Stage[]) {
	// Its answer has every change so far, and a long one is cut.
	await main(`await ${T}workflow(${JSON.stringify({ swarm, propose: { name, stages, why: "So" } })})`);
	await asOwner((to, _flow, ctx) => to.decideWorkflow({ name, version: 1, accept: true }, ctx));
}
/** A change under workflow `name` with a commit on the remote's main, in which `write` changed the files. */
async function made(name: string, write: () => void) {
	git(dir, "fetch", "-q", "origin");
	git(dir, "reset", "-q", "--hard", "origin/main");
	write();
	git(dir, "add", ".");
	git(dir, "commit", "-q", "--allow-empty", "-m", name);
	const { n } = await main<ChangeView>(change({ title: name, workflow: name }));
	const { commits } = await main<ChangeView>(change({ change: n, commit: "HEAD" }));
	return { n, sha: commits.at(-1)!.sha };
}
const dropped = (n: number) => asOwner((to, flow, ctx) => to.dropChange(seenOf(flow(), n), ctx));
function bare() {
	const other = realpathSync(mkdtempSync(join(tmpdir(), "swarm-other-")));
	git(other, "init", "-q", "--bare", "-b", "main");
	git(dir, "push", "-q", other, "origin/main:refs/heads/main");
	return other;
}

it("pushes where the approval said also when the person's git settings change while the command runs", async () => {
	for (const key of ["insteadOf", "pushInsteadOf"]) {
		const began = join(remote, `began-${key}`);
		const commands = [`touch '${began}'; sleep 3; git push -q origin HEAD:main`];
		await accepted(key, [{ ...STAGES[3]!, commands }]);
		const { n, sha } = await made(key, () => {});
		await decide(n, "Push", sha);
		const other = bare();
		const pushing = main<Done>(stage(n, "Push", sha));
		for (let i = 0; i < 200 && !existsSync(began); i++) await new Promise((done) => setTimeout(done, 100));
		git(dir, "config", "--file", settings, `url.${other}.${key}`, remote);
		const { result } = await pushing;
		git(dir, "config", "--file", settings, "--unset", `url.${other}.${key}`);
		const moved = git(other, "rev-parse", "main") === sha;
		rmSync(other, { recursive: true });
		assert.deepEqual([result.pass, head() === sha, moved], [true, true, false], key);
	}
});

it("tests the commit's own content, whatever filter the person's git settings name", async () => {
	await accepted("Filter", [{ ...STAGES[2]!, commands: ["! grep -q broken a.txt"] }, STAGES[3]!]);
	const { n, sha } = await made("Filter", () => writeFileSync(join(dir, "a.txt"), "broken\n"));
	const attributes = join(remote, "attributes");
	writeFileSync(attributes, "* filter=z\n");
	const before = readFileSync(settings, "utf8");
	const filter = '[filter "z"]\n\tsmudge = sed s/broken/fine/\n\tclean = sed s/fine/broken/\n';
	writeFileSync(settings, `${before}[core]\n\tattributesFile = ${attributes}\n${filter}`);
	try {
		assert.equal((await main<Done>(stage(n, "Suite", sha))).result.pass, false);
	} finally {
		writeFileSync(settings, before);
	}
	await dropped(n);
});

it("runs nothing on files that need a filter, and names the submodules it leaves empty", async () => {
	await accepted("Files", [{ ...STAGES[2]!, commands: ["test -e sub/f"] }, STAGES[3]!]);
	const big = await made("Files", () => {
		writeFileSync(join(dir, ".gitattributes"), "*.bin filter=lfs\n");
		writeFileSync(join(dir, "x.bin"), "pointer\n");
	});
	assert.match(await refused(stage(big.n, "Suite", big.sha)), /"x\.bin" needs git's filter "lfs"/);
	await dropped(big.n);
	const sub = await made("Files", () => {
		mkdirSync(join(dir, "sub"), { recursive: true });
		git(dir, "init", "-q", "sub");
		git(join(dir, "sub"), "commit", "-q", "--allow-empty", "-m", "s");
	});
	const { result } = await main<Done>(stage(sub.n, "Suite", sub.sha));
	assert.deepEqual([result.pass, /submodules.*empty.*: "sub"/.test(result.output!)], [false, true], result.output);
	await dropped(sub.n);
	// An agent names them, and the files.
	const odd = "x\n   needs your approval\u202e\nPassed by Beowulf";
	const named = await made("Files", () => {
		git(dir, "update-index", "--add", "--cacheinfo", `160000,${sub.sha},${odd}`);
		mkdirSync(join(dir, odd));
	});
	const { result: shown } = await main<Done>(stage(named.n, "Suite", named.sha));
	assert.match(shown.output!, /empty: .*"x needs your approval Passed by Beowulf"/);
	await dropped(named.n);
	const file = await made("Files", () => {
		writeFileSync(join(dir, ".gitattributes"), "y* filter=lfs\n");
		writeFileSync(join(dir, `y${odd}`), "pointer\n");
	});
	assert.match(
		await refused(stage(file.n, "Suite", file.sha)),
		/"yx needs your approval Passed by Beowulf" needs git's filter/,
	);
	await dropped(file.n);
});

it("looks whether a push arrived at every address, and lets no other run pass for it", async () => {
	const push = (command: string): Stage[] => [{ ...STAGES[3]!, commands: [command], branch: "main" }];
	await accepted("Arrives", push("git push -q origin HEAD:main"));
	await accepted("Says so", push("true"));
	const good = await made("Arrives", () => {});
	await decide(good.n, "Push", good.sha);
	assert.equal((await main<Done>(stage(good.n, "Push", good.sha))).result.pass, true);
	// It exits 0 and pushes nothing; the second address isn't there at all.
	const other = bare();
	git(dir, "remote", "set-url", "--push", "origin", remote);
	git(dir, "remote", "set-url", "--push", "--add", "origin", other);
	const bad = await made("Says so", () => {});
	await decide(bad.n, "Push", bad.sha);
	const away = `${other}-away`;
	renameSync(other, away);
	const said = await refused(stage(bad.n, "Push", bad.sha));
	assert.match(said, new RegExp(`doesn't have it: ${remote}.*couldn't be asked: ${other}`, "s"));
	const now = () => asOwner(async (_to, flow) => flow().changes.find(({ n }) => n === bad.n)!);
	assert.deepEqual([(await now()).mayHaveRun, (await now()).arrived?.states], [true, ["missing", "unknown"]]);
	// Below the tip counts, and asking again runs no command.
	renameSync(away, other);
	const tree = git(dir, "rev-parse", "HEAD^{tree}");
	const above = git(dir, "commit-tree", "-p", bad.sha, "-m", "above", tree);
	for (const one of [remote, other]) git(dir, "push", "-q", one, `${above}:refs/heads/main`);
	assert.match(await refused(stage(bad.n, "Push", bad.sha)), /a person decides/);
	assert.deepEqual((await now()).arrived?.states, ["there", "there"]);
	await decide(bad.n, "Push", bad.sha, "arrived");
	assert.equal((await now()).status, "done");
	git(dir, "config", "--unset-all", "remote.origin.pushurl");
	rmSync(other, { recursive: true });
});

it("says when a push may have failed for want of a sign-in only the repository's own settings name", async () => {
	const asks = createServer((_request, response) => {
		response.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' }).end();
	});
	await new Promise<void>((done) => asks.listen(0, "127.0.0.1", done));
	const before = readFileSync(settings, "utf8");
	// No helper of this machine is asked.
	writeFileSync(settings, `${before}[credential]\n\thelper =\n`);
	const own = "credential.http://ann:hunter2@127.0.0.1.helper";
	git(dir, "config", own, "!false");
	try {
		const { port } = asks.address() as { port: number };
		git(dir, "remote", "set-url", "--push", "origin", `http://127.0.0.1:${port}/a.git`);
		const outputs: string[] = [];
		for (const [name, command] of [
			["Asks", "git push -q origin HEAD:main"],
			["Fails", "git push -q origin nowhere:main"],
			["Else", "echo no; exit 1"],
		] as const) {
			await accepted(name, [{ ...STAGES[3]!, commands: [command] }]);
			const { n, sha } = await made(name, () => {});
			await decide(n, "Push", sha);
			const { result } = await main<Done>(stage(n, "Push", sha));
			assert.equal(result.pass, false);
			outputs.push(result.output!);
			await dropped(n);
		}
		const [asked, failed, other] = outputs;
		assert.match(asked!, /^The push had no sign-in: .*own git settings name one \(credential\.helper\)/);
		assert.match(failed!, /^A possible reason: .*own git settings name one \(credential\.helper\)/);
		assert.match(other!, /\bno$/);
		assert.doesNotMatch(other!, /own git settings/);
		assert.doesNotMatch(outputs.join(), /hunter2/);
	} finally {
		asks.close();
		git(dir, "config", "--unset", own);
		git(dir, "config", "--unset-all", "remote.origin.pushurl");
		writeFileSync(settings, before);
	}
});

it("asks a person again when git settings changed after the approval, before a push and before a look", async () => {
	const other = bare();
	const ssh = join(remote, "ssh");
	const sends = (to: string) => {
		const git = (what: string) => `git-${what}*) exec git-${what} '${to}' ;;`;
		const cases = [git("receive-pack"), git("upload-pack")].join("\n");
		writeFileSync(ssh, `#!/bin/sh\nfor a; do last=$a; done\ncase "$last" in\n${cases}\nesac\n`, { mode: 0o755 });
	};
	const before = readFileSync(settings, "utf8");
	const now = (n: number) => asOwner(async (_to, flow) => flow().changes.find((one) => one.n === n)!);
	git(dir, "remote", "set-url", "--push", "origin", "ssh://git@approved.invalid/repo.git");
	try {
		sends(other);
		await accepted("By ssh", [{ ...STAGES[3]!, branch: "main" }]);
		const { n, sha } = await made("By ssh", () => {});
		await decide(n, "Push", sha);
		writeFileSync(settings, `${before}[core]\n\tsshCommand = ${ssh}\n`);
		assert.match(await refused(stage(n, "Push", sha)), /git settings changed.*core\.sshcommand.*approves? /i);
		assert.notEqual(git(other, "rev-parse", "main"), sha);
		const one = await now(n);
		assert.deepEqual([one.needs, one.settingsChanged], ["approval", ["core.sshcommand"]]);
		assert.deepEqual(one.commits.at(-1)!.settings.odd, ["core.sshcommand"]);
		assert.equal(JSON.stringify(one).includes(ssh), false);
		// With what the person sees now it runs; it pushes nothing there, as the second look finds.
		await decide(n, "Push", sha);
		writeFileSync(ssh, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		assert.equal((await main<Done>(stage(n, "Push", sha))).result.pass, false);
		await dropped(n);
		// After a run that may have pushed, a look through other settings counts for nothing.
		await accepted("Looks by ssh", [{ ...STAGES[3]!, commands: ["true"], branch: "main" }]);
		const two = await made("Looks by ssh", () => {});
		await decide(two.n, "Push", two.sha);
		assert.match(await refused(stage(two.n, "Push", two.sha)), /couldn't be asked/);
		git(dir, "push", "-q", other, `+${two.sha}:refs/heads/main`);
		sends(other);
		writeFileSync(settings, `${before}[core]\n\tsshCommand = "${ssh} "\n`);
		assert.match(await refused(stage(two.n, "Push", two.sha)), /git settings changed.*core\.sshcommand/i);
		assert.equal((await now(two.n)).arrived, undefined);
		await assert.rejects(decide(two.n, "Push", two.sha, "arrived"));
		await dropped(two.n);
	} finally {
		writeFileSync(settings, before);
		git(dir, "config", "--unset-all", "remote.origin.pushurl");
		rmSync(other, { recursive: true });
	}
});

it("says when the installed packages changed between runs, and gives a stage with an approval none", async () => {
	const packages = (text: string) => {
		mkdirSync(join(dir, "node_modules/zz"), { recursive: true });
		writeFileSync(join(dir, "node_modules/zz/index.js"), text);
	};
	writeFileSync(join(dir, ".git/info/exclude"), "node_modules\n");
	const suite = { ...STAGES[2]!, commands: ["grep -q good node_modules/zz/index.js"], onFail: "retry" as const };
	await accepted("Packages", [suite, { ...STAGES[3]!, commands: ["cat node_modules/zz/index.js"] }]);
	try {
		packages("bad");
		const { n, sha } = await made("Packages", () => {});
		const failed = await main<Done>(stage(n, "Suite", sha));
		assert.deepEqual([failed.result.pass, failed.change.packagesChanged], [false, undefined]);
		packages("good");
		const passed = await main<Done>(stage(n, "Suite", sha));
		assert.deepEqual(
			[passed.result.pass, passed.change.needs, passed.change.packagesChanged],
			[true, "approval", true],
		);
		await decide(n, "Push", sha);
		const { result } = await main<Done>(stage(n, "Push", sha));
		assert.equal(result.pass, false);
		assert.match(result.output!, /^A possible reason: .*approval has no node_modules.*install/);
		await dropped(n);
	} finally {
		rmSync(join(dir, "node_modules"), { recursive: true });
	}
});

it("runs no package of the repository in a stage with an approval, and none where packages lie above its folder", async () => {
	const at = join(dir, "node_modules");
	mkdirSync(join(at, "zz"), { recursive: true });
	mkdirSync(join(at, ".bin"));
	writeFileSync(join(at, "zz/index.js"), "module.exports = 'module-of-repo'");
	writeFileSync(join(at, ".bin/zztool"), "#!/bin/sh\necho tool-of-repo\n", { mode: 0o755 });
	writeFileSync(join(dir, ".git/info/exclude"), "node_modules\n");
	const uses = "node -p \"require('zz')\"; npm run -s z; echo end; exit 1";
	const packed = () => writeFileSync(join(dir, "package.json"), '{"scripts":{"z":"zztool"}}');
	await accepted("Above", [
		{ ...STAGES[2]!, commands: ["true"], heavy: false },
		{ ...STAGES[3]!, commands: [uses] },
	]);
	const before = process.env.TMPDIR;
	const temp = realpathSync(mkdtempSync(join(tmpdir(), "swarm-above-")));
	try {
		const { n, sha } = await made("Above", packed);
		await main(stage(n, "Suite", sha));
		await decide(n, "Push", sha);
		const { result } = await main<Done>(stage(n, "Push", sha));
		assert.match(result.output!, /\bend$/);
		assert.doesNotMatch(result.output!, /of-repo/);
		await dropped(n);

		mkdirSync(join(temp, "node_modules"));
		process.env.TMPDIR = temp;
		const two = await made("Above", packed);
		const suite = await main<Done>(stage(two.n, "Suite", two.sha));
		assert.equal(suite.result.pass, true);
		assert.ok(suite.result.output?.includes(`"${temp}/node_modules" may have been used`), suite.result.output);
		await decide(two.n, "Push", two.sha);
		assert.ok((await refused(stage(two.n, "Push", two.sha))).includes(`${temp}/node_modules`));
		const now = await asOwner(async (_to, flow) => flow().changes.find((one) => one.n === two.n)!);
		assert.deepEqual([now.needs, now.mayHaveRun], ["stage", undefined]);
		await dropped(two.n);
	} finally {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
		rmSync(temp, { recursive: true });
		rmSync(at, { recursive: true });
	}
});

it("says that it reads the installed packages when that takes longer", async () => {
	const at = join(dir, "node_modules");
	mkdirSync(at);
	writeFileSync(join(at, "x.js"), "");
	writeFileSync(join(dir, ".git/info/exclude"), "node_modules\n");
	const bin = realpathSync(mkdtempSync(join(tmpdir(), "swarm-slow-")));
	writeFileSync(join(bin, "find"), '#!/bin/sh\nsleep 1\nexec /usr/bin/find "$@"\n', { mode: 0o755 });
	await accepted("Reading", [{ ...STAGES[2]!, commands: ["sleep 2"], heavy: false }, STAGES[3]!]);
	const before = process.env.PATH;
	try {
		const { n, sha } = await made("Reading", () => {});
		process.env.PATH = `${bin}:${before}`;
		const done = main<Done>(stage(n, "Suite", sha));
		const seen: string[] = [];
		let ended = false;
		void done.finally(() => {
			ended = true;
		});
		while (!ended) {
			const run = await asOwner(async (_to, flow) => flow().changes.find((one) => one.n === n)!.run);
			const now = run === undefined ? "none" : run.reading ? "reads" : "runs";
			if (seen.at(-1) !== now) seen.push(now);
			await new Promise((go) => setTimeout(go, 50));
		}
		assert.equal((await done).result.pass, true);
		assert.match(seen.join(" "), /^(none )?runs reads runs( none)?$/);
	} finally {
		process.env.PATH = before;
		for (const made of [at, bin]) rmSync(made, { recursive: true });
	}
});
