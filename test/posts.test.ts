// The board's one list of posts: numbers, recipients, its cap, and a swarm stored by version 1.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { MAX_NOTES, SwarmKind, SwarmKindV1, SwarmKindV3, SwarmStateV1, SwarmStateV2 } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";
import server from "../server.ts";
import { EMPTY } from "../src/plan.ts";
import { checkText, named, post } from "../src/posts.ts";

const members = [
	{ name: "ann", brief: "Write" },
	{ name: "ann-2", brief: "Write more" },
	{ name: "vera", brief: "Check", verifier: true },
];

it("finds the members a text names", () => {
	assert.deepEqual(named(members, "@Ann, see @coordinator. @nobody"), ["coordinator", "ann"]);
	assert.deepEqual(named(members, "(@ann-2) mail me at x@vera"), ["ann-2"]);
});

it("numbers posts on past the cap, and sends none to its writer", () => {
	const state = { ...EMPTY, members };
	for (let count = 0; count <= MAX_NOTES; count += 1) post(state, "ann", ["ann", "vera"], "hi");
	assert.equal(state.notes.length, MAX_NOTES);
	assert.deepEqual([state.notes[0]!.n, state.notes.at(-1)!.n], [2, MAX_NOTES + 1]);
	assert.deepEqual(state.notes[0]!.to, ["vera"]);
});

it("says a check in one line", () => {
	const verdict = { sha: "abcdef1234", pass: false, by: "vera", at: 1 };
	assert.equal(checkText("docs", verdict), "Check of docs failed at abcdef1");
	assert.equal(checkText("docs", { ...verdict, pass: true, summary: "ok" }), "Check of docs passed at abcdef1: ok");
});

it("loads a swarm version 2 stored as it is", async () => {
	const old: SwarmStateV2 = {
		...{ revision: 2, goal: "Ship", members, approved: true, tasks: [] },
		// Passed before only a check of the whole did that.
		integration: { branch: "b", sha: "s", verdict: { sha: "s", pass: true, by: "vera", at: 5 } },
		notes: [{ n: 7, by: "ann", to: ["vera"], at: 5, text: "@vera please look" }],
	};
	assert.deepEqual(await reloaded(SwarmKindV3, 2, SwarmStateV2, old), old);
});

it("shows a member's level to nobody who holds the swarm from before levels, and takes their plans", async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer({ name: swarmPlugin.name, root, server }, SwarmKind, context);
	try {
		const ann = { name: "ann", brief: "Write" };
		const vera = { name: "vera", brief: "Check", verifier: true };
		const thing = await k.thingIn(k.pi, "New", { goal: "Ship", members: [{ ...ann, level: "hard" }, vera] });
		await k.host.root(async (ctx) => {
			const old = await ctx.get(SwarmKindV3.contract, { workspace: k.pi, thing });
			assert.deepEqual(withTicks(old, "read")!.swarm.value.members, [ann, vera]);
			await withTicks(old, "work")!.plan({ goal: "Ship it", members: [ann, vera] }, ctx);
			assert.equal(withTicks(old, "read")!.swarm.value.goal, "Ship it");
			// It can't say which plan it read.
			await assert.rejects(withTicks(old, "work")!.started({ members: [ann, vera] }, ctx), /Swarm was updated/);
		}, context);
		assert.deepEqual(k.world.errors, []);
	} finally {
		await k.close();
	}
});

it("loads a swarm version 1 stored", async () => {
	const old: SwarmStateV1 = {
		...{ revision: 2, goal: "Ship", members, approved: true, tasks: [] },
		notes: [
			{ by: "ann", at: 5, text: "@vera please look" },
			{ by: "vera", at: 6, text: "Fine" },
		],
	};
	assert.deepEqual(await reloaded(SwarmKindV1, 1, SwarmStateV1, old), {
		...old,
		notes: [
			{ n: 1, by: "ann", to: ["vera"], at: 5, text: "@vera please look" },
			{ n: 2, by: "vera", to: [], at: 6, text: "Fine" },
		],
	});
});

/** What a swarm stored by an older plugin as `old` reads once this one took over. */
async function reloaded(
	Kind: typeof SwarmKindV1 | typeof SwarmKindV3,
	version: number,
	schema: typeof SwarmStateV1 | typeof SwarmStateV2,
	old: SwarmStateV1 | SwarmStateV2,
): Promise<unknown> {
	const State = swarmPlugin.thingValue(Kind as typeof SwarmKindV1, "state", {
		version,
		schema: schema as typeof SwarmStateV1,
		empty: { ...EMPTY, notes: [] },
	});
	const before = defineFacet((host) => {
		thingServer(host, Kind as typeof SwarmKindV1, {
			values: [State],
			making: async ({ thing }, ctx) => {
				await State.start(thing, old, ctx);
			},
			implement: ({ thing, self }) => ({ swarm: () => State.at(self, thing).value }) as never,
		});
	});
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer({ name: swarmPlugin.name, root, server: before }, SwarmKind, context);
	try {
		const thing = await k.thingIn(k.pi, "Old", { goal: "Ship", members: [{ name: "ann", brief: "Write" }] });
		await k.world.reload(swarmPlugin.name, context, server);
		const person = await k.person("Ann");
		const now = await k.holding(
			person,
			k.pi,
			thing,
			async (ref) => (ref as { swarm?: { value: unknown } }).swarm?.value,
		);
		assert.deepEqual(k.world.errors, []);
		return now;
	} finally {
		await k.close();
	}
}
