// A person's buttons with a real session worker process: approving wakes the coordinator, which starts the members;
// stopping tells it so and stops them.
import assert from "node:assert/strict";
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
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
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
import { SwarmKind } from "../contract.ts";

type Row = { name: string; conversation: ConversationKey };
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

before(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	const by = { kind: "person", person: owner.person } as const;
	const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(
		t,
		{
			workspace: pi,
			by: owner,
			script: [
				callAnswer("codemode", { code: `store("swarm", (await ${T}plan(${JSON.stringify(PLAN)})).swarm);` }),
				"Planned.",
				callAnswer("codemode", {
					code: `const { spawns } = await ${T}start({ swarm: load("swarm") });
for (const spawn of spawns) await tools.pi__subagents__tools__spawn(spawn);`,
				}),
				"Done.",
			],
		},
		context,
	);
	session = await t.host.root(async (ctx) => {
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const args = { workspace: pi, name: "Swarm", input: { model }, by };
		return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, args, ctx)).workspace);
	}, context);
});
after(() => t?.close(context));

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
	return ctx.get(SwarmKind.contract, { workspace: session, thing: idOf(SwarmKind, row!)! });
}

it("starts the members once a person approves, and tells the coordinator of a stop", async () => {
	await asOwner(async (ctx) => {
		await withTicks(await mainOf(ctx), "send")!.submit(
			{ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() },
			ctx,
		);
		await told("Planned.", ctx);
		const ref = await swarmOf(ctx);
		const { swarm } = withTicks(ref, "read")!;
		const decide = withTicks(ref, "decide")!;
		assert.equal(swarm.value.approved, false);

		await decide.approve({ revision: swarm.value.revision }, ctx);
		await told("A person approved the plan", ctx);
		await until(swarm, ({ members }) => members.every(({ started }) => started), within("the start", ctx));
		const { subagents } = await agentOf(ctx);
		const list = subagents as unknown as Parameters<typeof until<{ rows: readonly Row[] }>>[0];
		const { rows } = await until(list, (now) => now.rows.length === 2, within("the members", ctx));
		assert.deepEqual(rows.map(({ name }) => name).sort(), ["ann", "vera"]);

		await decide.stop({ conversations: rows.map(({ conversation }) => conversation) }, ctx);
		await told("A person stopped the members", ctx);
		await until(swarm, ({ approved }) => !approved, within("the approval taken back", ctx));
	});
	assert.deepEqual(t.errors, []);
});
