// The way back stays open: a swarm used under this version opens again in the last one without changes, and here again.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { type Plan, type Stage, SwarmKind, SwarmKindV4 } from "../contract.ts";

type Call = Ctx<PiRoamPrincipal>;
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const T = "tools.beowulf__swarm__swarm__";
const PLAN = {
	goal: "Check the docs",
	members: [
		{ name: "ann", brief: "Read them" },
		{ name: "vera", brief: "Check ann", verifier: true },
	],
};

let t: TestServer;
let owner: PagePerson;
let session: SessionId;

let dir: string;
let old: string;
/** The last version without changes and workflows. */
const BEFORE_CHANGES = "73dd819";
const known = spawnSync("git", ["-C", ROOT, "cat-file", "-e", `${BEFORE_CHANGES}^{commit}`]).status === 0;

before(async () => {
	dir = mkdtempSync(join(tmpdir(), "swarm-e2e-"));
	if (!known) return;
	old = join(dir, "old");
	mkdirSync(old);
	// Through a file: tar may stop reading before the end of a pipe, which then breaks.
	const files = join(dir, "old.tar");
	execFileSync("git", ["-C", ROOT, "archive", "-o", files, BEFORE_CHANGES]);
	execFileSync("tar", ["-xf", files, "-C", old]);
	symlinkSync(join(ROOT, "node_modules"), join(old, "node_modules"));
	t = await testServer({ plugins: [old, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
});
after(async () => {
	await t?.close(context);
	rmSync(dir, { recursive: true, force: true });
});

const piOf = () => t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
const modelOf = async (script: string[]) => {
	const provider = await testModelProvider(t, { workspace: await piOf(), by: owner, script }, context);
	return { provider, model: ids.model("faux-1"), thinking: "off" } as const;
};

/** A session whose agent plans `plan`, and once approved starts its members, then runs `more`. */
async function planning(plan: Plan, more = ""): Promise<SessionId> {
	const by = { kind: "person", person: owner.person } as const;
	const model = await modelOf([
		callAnswer("codemode", { code: `store("swarm", (await ${T}plan(${JSON.stringify(plan)})).swarm);` }),
		"Planned.",
		callAnswer("codemode", {
			code: `const { spawns } = await ${T}start({ swarm: load("swarm") });
for (const spawn of spawns) await tools.pi__subagents__tools__spawn(spawn);
${more}`,
		}),
		"Done.",
	]);
	const pi = await piOf();
	return t.host.root(async (ctx) => {
		const args = { workspace: pi, name: "Swarm", input: { model }, by };
		return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, args, ctx)).workspace);
	}, context);
}

async function asOwner<A>(act: (ctx: Call) => Promise<A>): Promise<A> {
	return (await t.client(owner, context)).root(act, context);
}

async function agentOf(ctx: Call) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
	return ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
}

async function mainOf(ctx: Call) {
	const { main } = await agentOf(ctx);
	const conversation = (await until(main, (key) => key !== null, within("the main conversation", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation });
}

/** Waits until the coordinator's conversation holds `text`. */
async function told(text: string, ctx: Call): Promise<void> {
	const { view } = withTicks(await mainOf(ctx), "read")!;
	const holds = (now: unknown) => JSON.stringify((now as ConversationView | null)?.entries ?? []).includes(text);
	await until(view, holds, within(text, ctx));
}

async function swarmOf(ctx: Call) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: SwarmKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the swarm", ctx))).rows;
	return ctx.get(SwarmKindV4.contract, { workspace: session, thing: idOf(SwarmKind, row!)! });
}
async function newOf(ctx: Call) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: SwarmKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the swarm", ctx))).rows;
	return ctx.get(SwarmKind.contract, { workspace: session, thing: idOf(SwarmKind, row!)! });
}

const on = async (root: string) => {
	const { dataDir } = t;
	assert.deepEqual(t.errors, []);
	await t.stop(context);
	t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER], dataDir }, context);
};
const go = async () => {
	session = await planning(PLAN);
	await asOwner(async (ctx) => {
		await withTicks(await mainOf(ctx), "send")!.submit(
			{ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() },
			ctx,
		);
		await told("Planned.", ctx);
	});
	return session;
};
const approveIt = () =>
	asOwner(async (ctx) => {
		const ref = await swarmOf(ctx);
		const { swarm } = withTicks(ref, "read")!;
		await withTicks(ref, "decide")!.approve({ revision: swarm.value.revision }, ctx);
		await until(swarm, ({ members }) => members.every(({ started }) => started), within("the start", ctx));
		await told("Done.", ctx);
	});
const state = () => asOwner(async (ctx) => JSON.stringify(withTicks(await swarmOf(ctx), "read")!.swarm.value));

const flow = <A>(act: (ref: Awaited<ReturnType<typeof newOf>>, ctx: Call) => Promise<A>) =>
	asOwner(async (ctx) => act(await newOf(ctx), ctx));
/** The changes, and what is stored with them. */
const changes = () =>
	flow(async (ref, ctx) =>
		JSON.stringify(await until(withTicks(ref, "read")!.flow, () => true, within("the changes", ctx))),
	);
type Decides = { decideStage(args: object, ctx: Call): Promise<unknown> };
type Work = NonNullable<ReturnType<typeof workOf>>;
const workOf = (ref: Awaited<ReturnType<typeof newOf>>) => withTicks(ref, "work");
const PUSHES = {
	pushes: [{ address: "https://example.com/r", id: "r" }],
	settings: { id: "s", keys: [], odd: [] },
};
const TARGET = { folder: "/r", ...PUSHES, commands: ["git push"] };
const LINES = {
	sha: "a".repeat(40),
	lines: 1,
	contains: [],
	repo: "/r",
	...PUSHES,
	by: "coordinator",
	conversation: "1" as never,
};

it("opens a swarm in the version before, in this one, and in both again", { skip: !known }, async () => {
	const first = await go();
	await approveIt();
	const waits = await go();
	session = first;
	const before = await state();

	await on(ROOT);
	assert.equal(await state(), before);
	assert.equal(await changes(), JSON.stringify({ workflows: [], changes: [], notices: [] }));
	const thing = await asOwner(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: SwarmKind.name, from: "" });
		const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the swarm", ctx))).rows;
		return idOf(SwarmKind, row!)!;
	});
	const stages: Stage[] = [
		{ name: "Push", by: "anyone", commands: ["git push"], waits: true, approval: true, onFail: "retry" },
	];
	// As the session's agents; no worker process is needed for that.
	const link = await t.client({ kind: "worker", session } as never, context);
	const asAgents = <A>(act: (work: Work, ctx: Call) => Promise<A>) =>
		link.root(async (ctx) => {
			const ref = await ctx.get(SwarmKind.contract, { workspace: session, thing });
			return act(workOf(ref)!, ctx);
		}, context);
	await asAgents((work, ctx) => work.propose({ name: "Release", stages, why: "So", by: "coordinator" }, ctx));
	await flow((ref, ctx) =>
		withTicks(ref, "decide")!.decideWorkflow({ name: "Release", version: 1, accept: true }, ctx),
	);
	await asAgents(async (work, ctx) => {
		await work.openChange({ title: "One", folder: "/r", after: [] }, ctx);
		await work.submit({ change: 1, ...LINES }, ctx);
	});
	// Asked straight, past what the types offer an agent.
	for (const decision of ["approved", "sentBack", "goOn"] as const)
		await link.root(async (ctx) => {
			const ref = await ctx.get(SwarmKind.contract, { workspace: session, thing });
			const asked = { change: 1, stage: "Push", commit: LINES.sha, seen: 0, ...TARGET, decision };
			const call = async () => (ref as unknown as Decides).decideStage(asked, ctx);
			await assert.rejects(call, /forbidden|may not|not a function/i);
		}, context);
	await flow((ref, ctx) =>
		withTicks(ref, "decide")!.decideStage(
			{ change: 1, stage: "Push", commit: LINES.sha, seen: 0, ...TARGET, decision: "approved" },
			ctx,
		),
	);
	await asOwner((ctx) => told('a person approved stage \\"Push\\"', ctx));
	const [stored, now] = [await changes(), await state()];
	assert.equal(now, before);
	session = waits;
	await approveIt();
	const approved = await state();
	const made = await go();
	const madeState = await state();

	await on(old);
	for (const [id, was] of [
		[first, before],
		[waits, approved],
		[made, madeState],
	] as const) {
		session = id;
		assert.equal(await state(), was);
	}
	await approveIt();
	const last = await state();

	await on(ROOT);
	assert.equal(await state(), last);
	session = first;
	assert.equal(await changes(), stored);
	assert.match(stored, /"needs":"stage"/);
	assert.deepEqual(t.errors, []);
});
