// A member's level, on a real session worker with a stand-in for Utils beside it: set, unset, changed, and without Utils.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type IdOf, until, withTicks } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { SettingsKind, type SwarmState } from "../contract.ts";
import { FAULTS, type LevelsSession, levelsSession } from "./levels-session.ts";

const T = "tools.beowulf__swarm__swarm__";
type Spawn = { name: string; model?: { model: string; thinking: string } };

/** Swarms start without a person, so that a case is only about the models. */
const startAlone = ({ server }: LevelsSession) =>
	server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: SettingsKind.name });
		const id = (await until(thing, (now) => now !== "", within("the settings", ctx))) as IdOf<typeof SettingsKind>;
		const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
		await withTicks(await ctx.get(SettingsKind.contract, { workspace, thing: id }), "edit")!.set({ auto: true }, ctx);
	}, context);

/** Runs `code` as the main agent's script; `ran` hears which model each member's request asks. */
async function script<R>({ h }: LevelsSession, code: string, ran?: (name: string, model: string) => void): Promise<R> {
	let sent = false;
	const answer = ({ messages }: { messages: readonly Message[] }, _: unknown, __: unknown, model: { id: string }) => {
		const member = /You are ([a-z]+), a member of swarm/.exec(
			JSON.stringify(messages.find(({ role }) => role === "user")),
		)?.[1];
		if (member !== undefined) ran?.(member, model.id);
		if (member !== undefined || sent) return fauxAssistantMessage("done");
		sent = true;
		return fauxAssistantMessage([fauxToolCall("codemode", { code: `return { value: ${code} };` })], {
			stopReason: "toolUse",
		});
	};
	h.respond(Array.from({ length: 30 }, () => answer) as never);
	await h.ask("go", context);
	const { text, isError } = h.results().at(-1)!;
	assert.equal(isError, false, text);
	return JSON.parse(text.slice(text.indexOf("{"))).value;
}
const plan = (session: LevelsSession, members: readonly object[], swarm?: string) =>
	script<{ swarm: string; approved: boolean }>(
		session,
		`await ${T}plan(${JSON.stringify({ goal: "G", members, ...(swarm === undefined ? {} : { swarm }) })})`,
	);
const START = (swarm: string) => `(await ${T}start({ swarm: "${swarm}" })).spawns`;
const models = (spawns: readonly Spawn[]) =>
	Object.fromEntries(spawns.map(({ name, model }) => [name, model && [model.model, model.thinking]]));

it("starts members on their level's model as it is then, and leaves those that run alone", async () => {
	const session = await levelsSession("with Utils");
	try {
		await startAlone(session);
		const provider = "named";
		const members = [
			{ name: "ann", brief: "Write", level: "hard" },
			{ name: "bob", brief: "Write", level: "medium" },
			{ name: "cid", brief: "Write", level: "hard", model: { provider, model: "own", thinking: "low" } },
			{ name: "vera", brief: "Check", verifier: true },
		];
		const { swarm } = await plan(session, members);
		// Set only after the plan: it is the start that reads it.
		await session.levels({ hard: "faux-thinking" });
		assert.deepEqual(models(await script(session, START(swarm))), {
			ann: ["faux-thinking", "off"],
			bob: undefined,
			cid: ["own", "low"],
			vera: undefined,
		});

		const ran: string[][] = [];
		const spawned = `await (async () => {
	const [ann] = ${START(swarm)};
	return await tools.pi__subagents__tools__spawn({ ...ann, wait: true });
})()`;
		await script(session, spawned, (...one) => ran.push(one));
		assert.deepEqual(ran, [["ann", "faux-thinking"]]);

		await session.levels({ hard: "faux-1" });
		const later = { name: "dan", brief: "Write", level: "hard" };
		await plan(session, [...members, later], swarm);
		const next = models(await script(session, START(swarm)));
		assert.deepEqual([next.dan, "ann" in next], [["faux-1", "off"], false]);
		const { members: kept } = await script<SwarmState>(session, `await ${T}read({ swarm: "${swarm}" })`);
		assert.deepEqual([kept[0]!.level, kept[0]!.model], ["hard", undefined]);
		assert.deepEqual(session.h.errors, []);
	} finally {
		await session.close();
	}
});

it("starts members on the session's model when Utils breaks, and says so", async () => {
	const session = await levelsSession("with Utils");
	try {
		await startAlone(session);
		const { swarm } = await plan(session, [
			{ name: "ann", brief: "Write", level: "hard" },
			{ name: "vera", brief: "Check", verifier: true },
		]);
		for (const fault of FAULTS) {
			await session.levels({ hard: fault });
			const at = Date.now();
			const started = await script<{ spawns: Spawn[]; note?: string }>(
				session,
				`await ${T}start({ swarm: "${swarm}" })`,
			);
			assert.ok(Date.now() - at < 5_000, fault);
			assert.deepEqual(models(started.spawns), { ann: undefined, vera: undefined }, fault);
			assert.match(started.note ?? "", /hard gave no model.*yours/, fault);
		}
		await session.levels({ hard: "faux-thinking" });
		const { note } = await script<{ note?: string }>(session, `await ${T}start({ swarm: "${swarm}" })`);
		assert.equal(note, undefined);
	} finally {
		await session.close();
	}
});

it("starts members on the session's model without Utils", async () => {
	const session = await levelsSession("without Utils");
	try {
		await startAlone(session);
		const { swarm } = await plan(session, [
			{ name: "ann", brief: "Write", level: "hard" },
			{ name: "vera", brief: "Check", level: "easy", verifier: true },
		]);
		assert.deepEqual(models(await script(session, START(swarm))), { ann: undefined, vera: undefined });
		assert.deepEqual(session.h.errors, []);
	} finally {
		await session.close();
	}
});
