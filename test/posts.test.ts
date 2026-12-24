// The board's one list of posts: numbers, recipients, its cap, and a swarm stored by version 1.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { MAX_NOTES, SwarmKind, SwarmKindV1, SwarmStateV1 } from "../contract.ts";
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

it("loads a swarm version 1 stored", async () => {
	const old: SwarmStateV1 = {
		...{ revision: 2, goal: "Ship", members, approved: true, tasks: [] },
		notes: [
			{ by: "ann", at: 5, text: "@vera please look" },
			{ by: "vera", at: 6, text: "Fine" },
		],
	};
	const empty: SwarmStateV1 = { ...EMPTY, notes: [] };
	const StateV1 = swarmPlugin.thingValue(SwarmKindV1, "state", { version: 1, schema: SwarmStateV1, empty });
	const serverV1 = defineFacet((host) => {
		thingServer(host, SwarmKindV1, {
			values: [StateV1],
			making: async ({ thing }, ctx) => {
				await StateV1.start(thing, old, ctx);
			},
			implement: ({ thing, self }) => ({ swarm: () => StateV1.at(self, thing).value }) as never,
		});
	});
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer({ name: swarmPlugin.name, root, server: serverV1 }, SwarmKind, context);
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
		assert.deepEqual(now, {
			...old,
			notes: [
				{ n: 1, by: "ann", to: ["vera"], at: 5, text: "@vera please look" },
				{ n: 2, by: "vera", to: [], at: 6, text: "Fine" },
			],
		});
		assert.deepEqual(k.world.errors, []);
	} finally {
		await k.close();
	}
});
