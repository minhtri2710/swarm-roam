// The cards of plans that wait, in a real session worker: one is raised for a plan a person must approve, and closed once
// that plan needs no answer, also when that happened while the worker was away.
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type IdOf,
	type SessionRequestRow,
	SessionRequests,
	sleep,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { PlanCard, SettingsKind, type SwarmId, SwarmKind } from "../contract.ts";
import { type LevelsSession, levelsSession } from "./levels-session.ts";

const T = "tools.beowulf__swarm__swarm__";
const MEMBERS = [{ name: "vera", brief: "Check it", verifier: true }];
let s: LevelsSession;
before(async () => {
	s = await levelsSession("without Utils");
});
after(() => s?.close());

/** The agent runs `code`; its answer. */
async function run<A>(code: string): Promise<A> {
	s.h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Done."),
	]);
	await s.h.ask("go", context);
	const { text, isError } = s.h.results().at(-1)!;
	assert.equal(isError, false, text);
	return JSON.parse(text.slice(text.search(/[[{]/))) as A;
}
const plan = (goal: string, swarm?: SwarmId) =>
	run<{ swarm: SwarmId; approved: boolean }>(
		`return await ${T}plan(${JSON.stringify({ goal, members: MEMBERS, ...(swarm === undefined ? {} : { swarm }) })});`,
	);

/** The session's cards, oldest first. */
const cards = () =>
	s.h.host.root(async (ctx) => {
		const requests = await ctx.get(SessionRequests, { session: s.h.session });
		const pages = await Promise.all([false, true].map((closed) => requests.page({ closed, limit: 100 }, ctx)));
		return pages
			.flatMap(({ rows }) => rows)
			.filter(({ type }) => type === PlanCard.name)
			.sort((a, b) => (a.request < b.request ? -1 : 1));
	}, context);
const statuses = (rows: readonly SessionRequestRow[]) => rows.map(({ status }) => status);
/** Waits until the cards are `wanted`. */
async function become(wanted: readonly string[]) {
	const limit = within(`the cards ${wanted.join()}`, context);
	for (;;) {
		const now = statuses(await cards());
		if (now.join() === wanted.join()) return;
		await sleep(50, limit).catch(() => assert.deepEqual(now, wanted));
	}
}
const approve = async (swarm: SwarmId) =>
	(await s.server.client(await owner(s.server, context), context)).root(async (ctx) => {
		const ref = await ctx.get(SwarmKind.contract, { workspace: s.h.workspace, thing: swarm });
		const { revision } = withTicks(ref, "read")!.swarm.value;
		await withTicks(ref, "decide")!.approve({ revision }, ctx);
	}, context);

let swarm: SwarmId;

it("asks with one card for the plan there now, and starts nobody", async () => {
	({ swarm } = await plan("First"));
	assert.deepEqual(statuses(await cards()), ["open"]);
	await plan("Second", swarm);
	assert.deepEqual(statuses(await cards()), ["closed", "open"]);
});

it("closes the card of a plan approved on the board", async () => {
	await approve(swarm);
	await become(["closed", "closed"]);
});

it("closes a card whose plan was approved while the worker was away", async () => {
	await plan("Third", swarm);
	await become(["closed", "closed", "open"]);
	// Within the time the worker leaves the page to answer the card itself.
	await approve(swarm);
	await s.h.restart(context);
	assert.deepEqual(statuses(await cards()), ["closed", "closed", "open"]);
	await become(["closed", "closed", "closed"]);
});

it("asks with no card for a plan that needs no person", async () => {
	await s.server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: SettingsKind.name });
		const id = (await until(thing, (now) => now !== "", within("the settings", ctx))) as IdOf<typeof SettingsKind>;
		const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
		await (await s.server.client(await owner(s.server, context), context)).root(async (own) => {
			const ref = await own.get(SettingsKind.contract, { workspace, thing: id });
			await withTicks(ref, "edit")!.set({ auto: true }, own);
		}, context);
	}, context);
	const before = (await cards()).length;
	assert.equal((await plan("Alone")).approved, true);
	assert.equal((await cards()).length, before);
	assert.deepEqual(s.h.errors, []);
});
