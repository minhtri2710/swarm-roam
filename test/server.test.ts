// What the server decides itself, whoever calls: the swarm held as a session's worker, past the tools and their checks.
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type IdOf,
	type PiRoamPrincipal,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ids, type KindServer, kindServer, refused } from "@earendil-works/pi-roam/v1/testing";
import { type Plan, SettingsKind, type SwarmId, SwarmKind, type SwarmState } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";
import server from "../server.ts";
import { SESSIONS } from "./session-access.ts";

type Work = NonNullable<ReturnType<typeof workOf>>;
type Decide = NonNullable<ReturnType<typeof decideOf>>;
type Call = Ctx<PiRoamPrincipal>;
const workOf = (ref: Awaited<ReturnType<typeof refOf>>) => withTicks(ref, "work");
const decideOf = (ref: Awaited<ReturnType<typeof refOf>>) => withTicks(ref, "decide");
const refOf = (ctx: Call, workspace: WorkspaceId, thing: SwarmId) => ctx.get(SwarmKind.contract, { workspace, thing });

const PLAN: Plan = { goal: "Ship", members: [{ name: "vera", brief: "Check it", verifier: true }] };
const session = ids.session("s1");
let k: KindServer<typeof SwarmKind>;
let place: WorkspaceId;

before(async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	k = await kindServer({ name: swarmPlugin.name, root, server }, SwarmKind, context, [SESSIONS]);
	place = await k.workspace(session);
});
after(() => k?.close());

/** Calls `swarm` as the session's agents; its state after. */
const asAgents = (swarm: SwarmId, act: (work: Work, ctx: Call) => Promise<unknown>): Promise<SwarmState> =>
	k.holding({ kind: "worker", session }, place, swarm, async (ref, ctx) => {
		const work = workOf(ref as Awaited<ReturnType<typeof refOf>>)!;
		await act(work, ctx);
		return work.swarm.value;
	});

/** A person sets that swarms start without approval, in `place`. */
const setAuto = async (auto: boolean) => {
	const { person } = await k.person("Ann");
	const by = { kind: "person", person } as const;
	const thing = (await k.things.make(
		{ kind: SettingsKind.name, name: "Swarm", workspace: place, input: {}, by },
		context,
	)) as IdOf<typeof SettingsKind>;
	await k.host.root(async (ctx) => {
		const ref = await ctx.get(SettingsKind.contract, { workspace: place, thing });
		await withTicks(ref, "edit")!.set({ auto }, ctx);
	}, context);
	return thing;
};

it("approves a plan by itself only under the setting, and behind no swarm that waits", async () => {
	const planned = async (swarm: SwarmId) => (await asAgents(swarm, (work, ctx) => work.planAuto(PLAN, ctx))).approved;
	const make = (name: string) => k.thingIn(place, name, PLAN);
	assert.equal(await planned(await make("No setting")), false);
	const off = await setAuto(false);
	assert.equal(await planned(await make("Off")), false);
	await k.things.remove({ workspace: place, thing: off }, context);
	await setAuto(true);
	const waits = await make("Behind those that wait");
	assert.equal(await planned(waits), false);
	for (const { thing } of await k.things.placesIn(place, context))
		if (thing !== waits && (await k.things.thing(thing, context))?.kind === SwarmKind.name)
			await k.things.remove({ workspace: place, thing }, context);
	assert.equal(await planned(await make("Behind one")), false);
	await k.things.remove({ workspace: place, thing: waits }, context);
});

it("proves a task with parts only at the commit merged last, also when it was merged during the check", async () => {
	const swarm = await k.thingIn(place, "Parts", PLAN);
	const items = [
		{ id: "whole", title: "Whole", owner: "coordinator" },
		{ id: "part", title: "Part", owner: "vera", parent: "whole", status: "done" as const },
	];
	const checked = async (sha: string, head?: string) => {
		const { tasks } = await asAgents(swarm, (work, ctx) => {
			const verdict = { sha, pass: true, by: "vera", at: Date.now() };
			return work.judge({ task: "whole", verdict, since: Date.now(), ...(head === undefined ? {} : { head }) }, ctx);
		});
		return tasks[0]!.proven ?? false;
	};
	const merged = (sha: string) => asAgents(swarm, (work, ctx) => work.integrated({ branch: "b", sha }, ctx));
	await asAgents(swarm, (work, ctx) => work.setTasks({ items, by: "coordinator" }, ctx));
	await merged("new");
	assert.equal(await checked("old"), false, "nothing was merged when the check began");
	assert.equal(await checked("old", "old"), false, "another commit was merged since the branch was read");
	assert.equal(await checked("new", "new"), true);
});

it("passes the merged commit only on a check of the whole, not on one of a task", async () => {
	const swarm = await k.thingIn(place, "Whole", PLAN);
	const checked = async (pass: boolean, task?: string) => {
		const { integration, notes } = await asAgents(swarm, (work, ctx) => {
			const verdict = { sha: "new", pass, by: "vera", at: Date.now() };
			return work.judge({ verdict, since: Date.now(), head: "new", ...(task === undefined ? {} : { task }) }, ctx);
		});
		return [integration!.verdict?.pass, /still needs its own check/.test(notes.at(-1)!.text)];
	};
	await asAgents(swarm, async (work, ctx) => {
		await work.setTasks({ items: [{ id: "a", title: "A", owner: "vera" }], by: "coordinator" }, ctx);
		await work.integrated({ branch: "b", sha: "new" }, ctx);
	});
	assert.deepEqual(await checked(true, "a"), [undefined, true], "a task passed");
	assert.deepEqual(await checked(false), [false, false]);
	assert.deepEqual(await checked(true, "a"), [false, true], "a task passed after the whole failed");
	assert.deepEqual(await checked(true), [true, false]);
	assert.deepEqual(await checked(true, "a"), [true, false], "a task passed after the whole did");
	assert.deepEqual(await checked(false, "a"), [false, false], "a task failed there");
});

/** Calls `swarm` as a person who may decide. */
const asPerson = async <T>(swarm: SwarmId, act: (decide: Decide, ctx: Call) => Promise<T>): Promise<T> =>
	k.holding(await k.person("Ann"), place, swarm, async (ref, ctx) =>
		act(decideOf(ref as Awaited<ReturnType<typeof refOf>>)!, ctx),
	);

it("says in the reader's words that the plan changed", async () => {
	const swarm = await k.thingIn(place, "Changed", PLAN);
	await asPerson(swarm, async (decide, ctx) => {
		await refused(decide.approve({ revision: 7 }, ctx), "invalid", "changed");
	});
});

it("keeps a finished swarm as it is, but for its cleanup and notes", async () => {
	const swarm = await k.thingIn(place, "Finished", PLAN);
	const done = await asAgents(swarm, async (work, ctx) => {
		await work.setTasks({ items: [{ id: "a", title: "A", owner: "vera", status: "done" }], by: "coordinator" }, ctx);
		await work.finish({ summary: "Done" }, ctx);
	});
	await asAgents(swarm, async (work, ctx) => {
		const verdict = { sha: "s", pass: false, by: "vera", at: 1 };
		for (const late of [
			() => work.setTasks({ items: [{ id: "a", status: "open" }], by: "vera" }, ctx),
			() => work.judge({ task: "a", verdict, since: 1 }, ctx),
			() => work.integrated({ branch: "b", sha: "s" }, ctx),
			() => work.finish({ summary: "Again" }, ctx),
			() => work.started({ revision: 1, members: [] }, ctx),
		])
			await assert.rejects(late(), /finished/);
		assert.deepEqual(work.swarm.value, done);
		await work.note({ text: "Bye", by: "vera" }, ctx);
		await work.cleaned({ paths: [], branches: [] }, ctx);
	});
});
