// A person's buttons with a real session worker process: approving wakes the coordinator, which starts the members;
// stopping tells it so and stops them.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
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
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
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
import { type Plan, SwarmKind } from "../contract.ts";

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

let dir: string;

before(async () => {
	dir = mkdtempSync(join(tmpdir(), "swarm-e2e-"));
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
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
	return ctx.get(SwarmKind.contract, { workspace: session, thing: idOf(SwarmKind, row!)! });
}

it("starts the members once a person approves, and tells the coordinator of a stop", async () => {
	session = await planning(PLAN);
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

for (const point of ["before", "after"] as const)
	it(`tells the coordinator once of an approval that a restart cut off right ${point} the send`, async () => {
		session = await planning(PLAN);
		const reached = Promise.withResolvers<void>();
		const swarm = await asOwner(async (ctx) => {
			const send = withTicks(await mainOf(ctx), "send")!;
			await send.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
			await told("Planned.", ctx);
			return swarmOf(ctx).then((ref) => withTicks(ref, "read")!.swarm.value);
		});
		// The server stops after it saved the approval: no answer to the send comes back.
		const host = t.host as { root: (act: (ctx: Call) => unknown, ...rest: unknown[]) => unknown };
		const run = host.root.bind(host);
		host.root = (act, ...rest) =>
			run(
				(ctx) => {
					const get = ctx.get.bind(ctx) as (...args: unknown[]) => unknown;
					// By name: the server loads modules of its own.
					const instead = async (contract: { name?: string }, ...args: unknown[]) => {
						const got = await get(contract, ...args);
						if (contract.name !== SessionControl.name) return got;
						const control = got as { send: (...args: unknown[]) => Promise<unknown> };
						return {
							send: async (...args: unknown[]) => {
								if (point === "after") await control.send(...args);
								reached.resolve();
								return new Promise(() => {});
							},
						};
					};
					return act(Object.assign(ctx, { get: instead }));
				},
				...rest,
			);
		const approving = asOwner(async (ctx) =>
			withTicks(await swarmOf(ctx), "decide")!.approve({ revision: swarm.revision }, ctx),
		).catch(() => {});
		await reached.promise;
		t = await t.restart(context);
		await approving;
		const heard = () =>
			asOwner(async (ctx) => {
				await told("A person approved the plan", ctx);
				const { swarm: now } = withTicks(await swarmOf(ctx), "read")!;
				await until(now, ({ members }) => members.every(({ started }) => started), within("the start", ctx));
				await told("Done.", ctx);
				const { view } = withTicks(await mainOf(ctx), "read")!;
				return JSON.stringify(view.value).split("A person approved the plan").length - 1;
			});
		assert.equal(await heard(), 1);
		t = await t.restart(context);
		await sleep(2000);
		assert.equal(await heard(), 1);
	});

it("stops the members and nobody else, whomever the caller names, also when they leave meanwhile", async () => {
	const log = join(dir, "log");
	const logged = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").sort() : []);
	const working = (name: string) =>
		modelOf([
			callAnswer("codemode", {
				code: `await tools.bash({ command: "echo ${name} >> '${log}'; sleep 5; echo ${name} ended >> '${log}'" });`,
			}),
			"Done.",
		]);
	const guest = { name: "guest", task: "Help", model: await working("guest") };
	session = await planning(
		{ goal: "Check", members: [{ name: "vera", brief: "Check", verifier: true, model: await working("vera") }] },
		`await tools.pi__subagents__tools__spawn(${JSON.stringify(guest)});`,
	);
	await asOwner(async (ctx) => {
		await withTicks(await mainOf(ctx), "send")!.submit(
			{ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() },
			ctx,
		);
		await told("Planned.", ctx);
		const ref = await swarmOf(ctx);
		const { swarm } = withTicks(ref, "read")!;
		const decide = withTicks(ref, "decide")!;
		await decide.approve({ revision: swarm.value.revision }, ctx);
		for (let i = 0; i < 100 && logged().length < 2; i++) await sleep(100);
		assert.deepEqual(logged(), ["guest", "vera"]);
		const { subagents } = await agentOf(ctx);
		const { rows } = await until(subagents, (now) => now.rows.length === 2, within("the subagents", ctx));
		const conversations = rows.flatMap((row) => (row.name === "guest" ? [row.conversation] : []));
		const caller = withCancel(ctx);
		void until(swarm, ({ approved }) => !approved, ctx).then(() => caller.cancel(new Error("left")));
		await Promise.allSettled([decide.stop({ conversations }, caller.context)]);
		for (let i = 0; i < 80 && !logged().includes("guest ended"); i++) await sleep(100);
		await sleep(500);
		assert.deepEqual(logged(), ["guest", "guest ended", "vera"]);
	});
});
