// An approval and whether the coordinator heard of it, with a stand-in for the session that fails when told to.
import assert from "node:assert/strict";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	ChordError,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	invalid,
	type PiRoamPrincipal,
	type WorkspaceId,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { callerKey } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { ids, type KindServer, kindServer, refused } from "@earendil-works/pi-roam/v1/testing";
import { type Plan, type SwarmId, SwarmKind } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";
import server from "../server.ts";
import { readers, SESSIONS } from "./session-access.ts";

type Call = Ctx<PiRoamPrincipal>;
type Ref = Awaited<ReturnType<typeof refOf>>;
const refOf = (ctx: Call, workspace: WorkspaceId, thing: SwarmId) => ctx.get(SwarmKind.contract, { workspace, thing });
const decideOf = (ref: Ref) => withTicks(ref, "decide")!;

const PLAN: Plan = { goal: "Ship", members: [{ name: "vera", brief: "Check it", verifier: true }] };
const session = ids.session("s1");
let k: KindServer<typeof SwarmKind>;
let place: WorkspaceId;

/** What the coordinator heard, by request id: a session drops a repeat. */
let heard = new Map<string, string>();
/** What happens to a send before it is heard, and before it is answered. */
let sent = async () => {};
let answered = async () => {};
beforeEach(() => {
	heard = new Map();
	sent = answered = async () => {};
});

before(async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	k = await kindServer({ name: swarmPlugin.name, root, server }, SwarmKind, context, [SESSIONS]);
	place = await k.workspace(session);
	const send = async ({ requestId, text }: { requestId: string; text: string }) => {
		await sent();
		heard.set(requestId, text);
		await answered();
	};
	// No session's worker runs here: the server's own calls to one get this.
	const host = k.host as { root: (act: (ctx: Call) => unknown, ...rest: unknown[]) => unknown };
	const run = host.root.bind(host);
	host.root = (act, ...rest) =>
		run(
			(ctx) => {
				const get = ctx.get.bind(ctx) as (...args: unknown[]) => unknown;
				const instead = (contract: unknown, ...args: unknown[]) =>
					contract === SessionControl ? { send } : get(contract, ...args);
				return act(Object.assign(ctx, { get: instead }));
			},
			...rest,
		);
});
after(() => k?.close());

const asPerson = async <T>(swarm: SwarmId, act: (decide: ReturnType<typeof decideOf>, ctx: Call) => Promise<T>) =>
	k.holding(await k.person("Ann"), place, swarm, async (ref, ctx) => act(decideOf(ref as Ref), ctx));
const started = (swarm: SwarmId, revision = 1) =>
	k.holding({ kind: "worker", session }, place, swarm, async (ref, ctx) => {
		const members = PLAN.members.map((member) => ({ ...member, started: true }));
		await withTicks(ref as Ref, "work")!.started({ revision, members }, ctx);
	});
const settled = () => new Promise((done) => setTimeout(done, 100));

it("keeps an approval the coordinator heard when the person leaves before the answer", async () => {
	const swarm = await k.thingIn(place, "Left", PLAN);
	const [told, left] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	answered = async () => {
		told.resolve();
		await left.promise;
	};
	await asPerson(swarm, async (decide, ctx) => {
		const caller = withCancel(ctx);
		const approving = decide.approve({ revision: 1 }, caller.context).catch(() => {});
		await told.promise;
		caller.cancel(new Error("left"));
		await approving;
		left.resolve();
		await settled();
		assert.deepEqual([decide.swarm.value.approved, heard.size], [true, 1]);
	});
});

it("keeps an approval whose answer was lost with the worker's link, and tells it once", async () => {
	const swarm = await k.thingIn(place, "Link", PLAN);
	answered = async () => {
		answered = async () => {};
		throw new ChordError({ code: "unavailable", reason: "busy", message: "The link dropped" });
	};
	await asPerson(swarm, async (decide, ctx) => {
		await decide.approve({ revision: 1 }, ctx);
		assert.deepEqual([decide.swarm.value.approved, heard.size], [true, 1]);
	});
});

it("takes back an approval that could not be sent, and tells the next one", async () => {
	const swarm = await k.thingIn(place, "Unsent", PLAN);
	await asPerson(swarm, async (decide, ctx) => {
		answered = async () => {
			throw invalid("args", "The session's work ended");
		};
		await assert.rejects(decide.approve({ revision: 1 }, ctx), /work ended/);
		assert.equal(decide.swarm.value.approved, false);
		answered = async () => {};
		await decide.approve({ revision: 1 }, ctx);
		assert.deepEqual([decide.swarm.value.approved, heard.size], [true, 2]);
	});
});

it("tells the coordinator once when two people approve at once", async () => {
	const swarm = await k.thingIn(place, "Twice", PLAN);
	await asPerson(swarm, async (decide, ctx) => {
		await Promise.all([decide.approve({ revision: 1 }, ctx), decide.approve({ revision: 1 }, ctx)]);
		assert.deepEqual([decide.swarm.value.approved, heard.size], [true, 1]);
	});
});

it("keeps an approval that members started on, though it could not be sent", async () => {
	const swarm = await k.thingIn(place, "Started", PLAN);
	const refuse = async () => {
		throw invalid("args", "The session's work ended");
	};
	await asPerson(swarm, async (decide, ctx) => {
		sent = async () => {
			await started(swarm);
			await refuse();
		};
		await decide.approve({ revision: 1 }, ctx);
		const { approved, members } = decide.swarm.value;
		assert.deepEqual([approved, members[0]?.started], [true, true]);

		// Members stopped before are no reason to keep the next approval. (No agent is here to stop, which stop reports.)
		await decide.stop({ conversations: [] }, ctx).catch(() => {});
		sent = refuse;
		await assert.rejects(decide.approve({ revision: 2 }, ctx), /work ended/);
		assert.equal(decide.swarm.value.approved, false);
		// The same start again, which changes nothing in the plan, is one all the same.
		sent = async () => {
			await started(swarm, 2);
			await refuse();
		};
		await decide.approve({ revision: 2 }, ctx);
		assert.equal(decide.swarm.value.approved, true);
	});
});

it("refuses a start of another plan than the approved one, and marks nobody started", async () => {
	answered = async () => {};
	const swarm = await k.thingIn(place, "Raced", PLAN);
	const read = () => asPerson(swarm, async (decide) => decide.swarm.value);
	await asPerson(swarm, async (decide, ctx) => {
		await decide.approve({ revision: 1 }, ctx);
		await decide.edit({ revision: 1, plan: { ...PLAN, goal: "Another" } }, ctx);
		await decide.approve({ revision: 2 }, ctx);
	});
	const before = await read();
	await assert.rejects(started(swarm, 1), /changed/);
	assert.deepEqual(await read(), before);
	await started(swarm, 2);
	assert.ok((await read()).members.every(({ started }) => started));
});

it("takes no approval from someone who may not write to the session's agent", async () => {
	const swarm = await k.thingIn(place, "Reader", PLAN);
	const bob = await k.person("Bob");
	readers.add(callerKey(bob));
	const approved = await k.holding(bob, place, swarm, async (ref, ctx) => {
		await refused(decideOf(ref as Ref).approve({ revision: 1 }, ctx), "forbidden", "mayNotSend");
		return decideOf(ref as Ref).swarm.value.approved;
	});
	assert.deepEqual([approved, heard.size], [false, 0]);
});

it("takes no approval of a swarm that lives above the session", async () => {
	const swarm = await k.thingIn(k.pi, "Above", PLAN);
	await asPerson(swarm, async (decide, ctx) => {
		await refused(decide.approve({ revision: 1 }, ctx), "invalid", "noSession");
		await refused(decide.stop({ conversations: [] }, ctx), "invalid", "noSession");
		assert.deepEqual([decide.swarm.value.revision, heard.size], [1, 0]);
	});
});
