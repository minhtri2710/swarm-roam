// The cards of what else waits for a person in a swarm, in a real session worker: one for each change to approve or decide
// on and each proposed workflow, closed once that moved on, also when it did while the worker was away.
import assert from "node:assert/strict";
import { after, before, beforeEach, it, mock, type TestContext } from "node:test";
import {
	ChordError,
	type Context,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	Request,
	type RequestId,
	SessionRequests,
	SessionRequestWrites,
	sleep,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { type Stage, type SwarmId, SwarmKind, WaitCard } from "../contract.ts";
import { WaitsDoc } from "../src/waits.ts";
import { type LevelsSession, levelsSession } from "./levels-session.ts";

const GOAL = "Ship the secret importer";
const TITLE = "Stop button for the secret";
const PLAN = { goal: GOAL, members: [{ name: "vera", brief: "Check it", verifier: true }] };
const STAGES: Stage[] = [
	{ name: "Self-check", by: "maker", items: ["narrow"], onFail: "fix" },
	{
		name: "Push",
		by: "anyone",
		commands: ["git push origin HEAD:main"],
		waits: true,
		approval: true,
		onFail: "retry",
	},
];
const SETTINGS = { id: "s", keys: [], odd: [] };
const PUSHES = [{ address: "https://example.com/importer", id: "o" }];
const TARGET = { folder: "/work/importer", pushes: PUSHES, settings: SETTINGS, commands: STAGES[1]!.commands! };
const caller = { name: "ann", conversation: "2" };
const sha = (letter: string) => letter.repeat(40);

type Act = readonly [method: string, args: unknown];
const PEOPLE = ["approve", "stop", "decideWorkflow", "decideStage", "dropChange"];
const open: Act = ["openChange", { title: TITLE, folder: "/work/importer", after: [], workflow: "Release" }];
const propose: Act = ["propose", { name: "Release", stages: STAGES, why: "One way", by: "coordinator" }];
const accept = (version: number): Act => ["decideWorkflow", { name: "Release", version, accept: true }];
const submit = (letter: string): Act => [
	"submit",
	{
		...{ change: 1, sha: sha(letter), lines: 12, by: "ann", conversation: "2", contains: [] },
		...{ repo: "/work/importer", pushes: PUSHES, settings: SETTINGS },
	},
];
const check = (letter: string, answer: "pass" | "fail" = "pass"): Act => [
	"answer",
	{
		doing: { change: 1, stage: "Self-check", commit: sha(letter), caller },
		answers: [{ item: "narrow", answer, ...(answer === "pass" ? {} : { note: "It is cut" }) }],
	},
];
const decide = (letter: string, stage: string, seen: number, decision: string): Act => [
	"decideStage",
	{
		...{ change: 1, stage, commit: sha(letter), seen, ...TARGET, lost: [], decision },
		...(stage === "Push" ? {} : { commands: [] }),
	},
];

let s: LevelsSession;
before(async () => {
	s = await levelsSession("without Utils");
	// Neither a card's entry nor a word to the coordinator reaches the session: its server would start a worker for that, a
	// second one beside the harness's.
	const deaf: Record<string, object> = {
		[SessionControl.name]: { send: async () => null },
		"pi.sessions.deliveries": { deliver: async () => ({ kind: "gone" }) },
	};
	const { host } = s.server;
	const root = host.root.bind(host);
	mock.method(host, "root", (act: (ctx: Call) => Promise<unknown>, ...more: [never]) =>
		root(
			async (ctx) => {
				const get = ctx.get.bind(ctx) as (contract: { name: string }, params: unknown) => unknown;
				const seen = (contract: { name: string }, params: unknown) => deaf[contract.name] ?? get(contract, params);
				Object.defineProperty(ctx, "get", { value: seen });
				return act(ctx);
			},
			...more,
		),
	);
});
after(() => s?.close());

type Call = Ctx<PiRoamPrincipal>;
const asOwner = async <A>(act: (ctx: Call) => Promise<A>) =>
	(await s.server.client(await owner(s.server, context), context)).root(act, context);

/** Calls the swarm's methods in turn: a person's as the owner, the agents' as server code. */
async function act(swarm: SwarmId, ...acts: Act[]) {
	for (const [method, args] of acts) {
		const call = async (ctx: Call) => {
			const ref = await ctx.get(SwarmKind.contract, { workspace: s.h.workspace, thing: swarm });
			const calls = { ...withTicks(ref, "work"), ...withTicks(ref, "decide") } as unknown as Readonly<
				Record<string, (args: unknown, ctx: unknown) => Promise<unknown>>
			>;
			await calls[method]!(args, ctx);
		};
		await (PEOPLE.includes(method) ? asOwner(call) : s.server.host.root(call, context));
	}
}

/** The versions of the workflow there are: it is the whole Pi's, not the case's. */
let versions = 0;
/** A swarm with an approved plan. */
async function running(): Promise<SwarmId> {
	const by = { kind: "plugin", plugin: ids.plugin("beowulf.swarm") } as const;
	const { thing } = await s.server.host.root(
		async (ctx) =>
			makeThing(
				await ctx.get(Things, {}),
				SwarmKind,
				{ workspace: s.h.workspace, name: "Importer", input: PLAN, by },
				ctx,
			),
		context,
	);
	await act(thing, ["approve", { revision: 1 }]);
	return thing;
}
/** One whose change 1 follows an accepted workflow. */
async function changing(): Promise<SwarmId> {
	const swarm = await running();
	await act(swarm, propose, accept(++versions), open);
	return swarm;
}
const remove = (swarm: SwarmId) =>
	asOwner(async (ctx) => {
		const place = withTicks(await ctx.get(Workspace, { workspace: s.h.workspace }), "move")!;
		await place.removeThing({ thing: swarm }, ctx);
	});

/** The session's cards of waits, oldest first. */
const cards = () =>
	s.h.host.root(async (ctx) => {
		const requests = await ctx.get(SessionRequests, { session: s.h.session });
		const pages = await Promise.all([false, true].map((closed) => requests.page({ closed, limit: 100 }, ctx)));
		return pages
			.flatMap(({ rows }) => rows)
			.filter(({ type }) => type === WaitCard.name)
			.sort((a, b) => (a.request < b.request ? -1 : 1));
	}, context);
let earlier: readonly RequestId[] = [];
beforeEach(async () => {
	earlier = (await cards()).map(({ request }) => request);
});
const fresh = async () => (await cards()).filter(({ request }) => !earlier.includes(request));
/** Waits until the open cards of the case say `wanted`, and stay so. */
async function waits(...wanted: string[]) {
	const now = async () => {
		const open = (await fresh()).filter(({ status }) => status === "open");
		return Promise.all(open.map(async ({ request }) => (await view(request)).description));
	};
	for (const end = Date.now() + 15_000; (await now()).join() !== wanted.join(); await sleep(50, context))
		if (Date.now() > end) assert.deepEqual(await now(), wanted);
	await sleep(400, context);
	assert.deepEqual(await now(), wanted);
}
const view = (request: RequestId) =>
	asOwner(async (ctx) => withTicks(await ctx.get(Request, { request }), "view")!.read({}, ctx));

const APPROVE = "A change waits for your approval.";
const DECIDE = "Commits failed. A change waits for your decision.";
// Also for those who may not edit the swarm's settings, whose decision it is not.
const ACCEPT = "A proposed workflow waits for a decision.";

it("asks for each change to approve once, says nothing of what it is, and closes when that is approved", async () => {
	const swarm = await changing();
	await act(swarm, submit("a"));
	await waits();
	await act(swarm, check("a"));
	await waits(APPROVE);
	const { input, ...rest } = await view((await fresh()).at(-1)!.request);
	assert.deepEqual(input, { swarm, waits: "approval" });
	for (const secret of [GOAL, TITLE, sha("a"), "aaaaaaa", "Push", "example.com"])
		assert.ok(!JSON.stringify(rest).includes(secret), secret);
	const before = (await fresh()).length;
	// A newer commit's wait is another one.
	await act(swarm, submit("b"));
	await waits();
	await act(swarm, check("b"));
	await waits(APPROVE);
	assert.equal((await fresh()).length, before + 1);
	await act(swarm, decide("b", "Push", 2, "approved"));
	await waits();
	await remove(swarm);
});

it("asks once whether to go on after two failed commits, not after one", async () => {
	const swarm = await changing();
	await act(swarm, submit("c"), check("c", "fail"));
	await waits();
	await act(swarm, submit("d"), check("d", "fail"));
	await waits(DECIDE);
	await act(swarm, decide("d", "Self-check", 2, "goOn"));
	await waits();
	await remove(swarm);
});

it("asks for a run that began and gave no result, also after its stage was approved", async () => {
	const swarm = await changing();
	await act(swarm, submit("e"), check("e"), decide("e", "Push", 1, "approved"));
	await waits();
	const doing = { change: 1, stage: "Push", commit: sha("e"), caller };
	await act(swarm, ["begin", { run: "r1", doing, target: TARGET }]);
	await waits(APPROVE);
	await remove(swarm);
	await waits();
});

it("asks for a proposed workflow, for its newest version only, until it is decided or the swarm is finished", async () => {
	const swarm = await running();
	await act(swarm, propose);
	await waits(ACCEPT);
	await act(swarm, propose);
	await waits(ACCEPT);
	assert.deepEqual(
		(await fresh()).map(({ status }) => status),
		["closed", "open"],
	);
	versions += 2;
	await act(swarm, accept(versions));
	await waits();
	await act(swarm, propose);
	versions++;
	await waits(ACCEPT);
	await act(swarm, ["finish", { summary: "Done" }]);
	await waits();
	await remove(swarm);
});

it("closes the card of a change once its swarm is stopped, whose plan then waits, and asks again after", async () => {
	const swarm = await changing();
	await act(swarm, submit("f"), check("f"));
	await waits(APPROVE);
	await act(swarm, ["stop", { conversations: [] }]);
	await waits();
	await act(swarm, ["approve", { revision: 2 }]);
	await waits(APPROVE);
	await remove(swarm);
	await waits();
});

it("keeps one card over a restart, and closes it when that was decided during one", async () => {
	const swarm = await changing();
	await act(swarm, submit("1"), check("1"));
	await waits(APPROVE);
	await s.h.restart(context);
	await waits(APPROVE);
	assert.equal((await fresh()).filter(({ status }) => status === "open").length, 1);
	const restarted = s.h.restart(context);
	await act(swarm, decide("1", "Push", 1, "approved"));
	await restarted;
	await waits();
	await remove(swarm);
});

it("asks once for what began to wait while the worker was away, and closes that of a swarm removed then", async () => {
	const swarm = await changing();
	await act(swarm, submit("2"));
	const restarted = s.h.restart(context);
	await act(swarm, check("2"));
	await restarted;
	await waits(APPROVE);
	const again = s.h.restart(context);
	await remove(swarm);
	await again;
	await waits();
});

it("finds the card again that a worker raised right before it ended", async () => {
	const swarm = await changing();
	await act(swarm, submit("3"), check("3"));
	await waits(APPROVE);
	const raised = (await fresh()).at(-1)!.request;
	const { durable } = await s.h.harness(context);
	await durable.commit(async (tx) => {
		const all = Object.values((await tx.doc(WaitsDoc)).waits);
		assert.equal(all.length, 1);
		for (const one of all) delete one.request;
	}, context);
	await s.h.restart(context);
	await waits(APPROVE);
	assert.equal((await fresh()).at(-1)!.request, raised);
	await remove(swarm);
	await waits();
});

it("asks no second time after a person declined the card", async () => {
	const swarm = await changing();
	await act(swarm, submit("4"), check("4"));
	await waits(APPROVE);
	const { request } = (await fresh()).at(-1)!;
	await asOwner(async (ctx) => withTicks(await ctx.get(Request, { request }), "respond")!.decline({}, ctx));
	await waits();
	await run();
	await waits();
	await s.h.restart(context);
	await waits();
	await remove(swarm);
	assert.deepEqual(s.h.errors, []);
});

/** A run of the session's agent. */
async function run() {
	s.h.respond([fauxAssistantMessage("Done.")]);
	await s.h.ask("go", context);
}
/** The session's agent takes back its newest card, as with Pi's tool for requests. */
const withdraw = async () => {
	const { request } = (await fresh()).at(-1)!;
	await s.h.host.root(async (ctx) => {
		await (await ctx.get(SessionRequestWrites, { session: s.h.session })).withdraw({ request }, ctx);
	}, context);
};

it("asks again after the session's next run when no person closed the card, once for each run", async () => {
	const swarm = await changing();
	await act(swarm, submit("5"), check("5"));
	await waits(APPROVE);
	const before = (await fresh()).length;
	for (const more of [1, 2]) {
		await withdraw();
		// What changes in the swarm brings none: only a run's end does.
		await act(swarm, [
			"openChange",
			{ title: `Other ${more}`, folder: "/work/importer", after: [], workflow: "Release" },
		]);
		await waits();
		await run();
		await waits(APPROVE);
		assert.equal((await fresh()).length, before + more);
	}
	await run();
	await waits(APPROVE);
	assert.equal((await fresh()).length, before + 2);
	await act(swarm, decide("5", "Push", 1, "approved"));
	await waits();
	await run();
	await waits();
	await remove(swarm);
});

it("asks again once an archived session is restored, and not for what a person declined", async () => {
	const [swarm, declined] = [await changing(), await changing()];
	await act(declined, submit("6"), check("6"));
	await waits(APPROVE);
	const { request } = (await fresh()).at(-1)!;
	await asOwner(async (ctx) => withTicks(await ctx.get(Request, { request }), "respond")!.decline({}, ctx));
	await act(swarm, submit("7"), check("7"));
	await waits(APPROVE);
	const shown = (await fresh()).at(-1)!.request;
	const archive = (archived: boolean) =>
		asOwner(async (ctx) => {
			const pi = await s.server.host.root(async (root) => (await root.get(Things, {})).pi({}, root), context);
			const place = withTicks(await ctx.get(Workspace, { workspace: pi }), "move")!;
			await place.archiveWorkspace({ workspace: s.h.workspace, archived }, ctx);
		});
	await archive(true);
	await archive(false);
	assert.equal((await view(shown)).outcome?.kind, "closed");
	await s.h.restart(context);
	await waits(APPROVE);
	await remove(swarm);
	await remove(declined);
	await waits();
});

it("asks no second time for a commit when a run on the one before it ends late", async () => {
	const swarm = await running();
	const tests: Stage = { name: "Tests", by: "anyone", commands: ["npm test"], onFail: "fix" };
	await act(swarm, ["propose", { name: "Release", stages: [tests, STAGES[1]!], why: "Tests", by: "coordinator" }]);
	await act(swarm, accept(++versions), open, submit("8"));
	const target = { ...TARGET, commands: tests.commands };
	const begin = (run: string, letter: string): Act => [
		"begin",
		{ run, doing: { change: 1, stage: "Tests", commit: sha(letter), caller }, target },
	];
	const ran = (run: string): Act => [
		"ran",
		{ run, result: { pass: true, command: "npm test", exitCode: 0, output: "" } },
	];
	await act(swarm, begin("old", "8"), submit("9"), begin("new", "9"), ran("new"));
	await waits(APPROVE);
	const { length } = await fresh();
	const { request } = (await fresh()).at(-1)!;
	await asOwner(async (ctx) => withTicks(await ctx.get(Request, { request }), "respond")!.decline({}, ctx));
	await waits();
	await act(swarm, ran("old"));
	await waits();
	assert.equal((await fresh()).length, length);
	await remove(swarm);
	assert.deepEqual(s.h.errors, []);
});

/** Until `end`, `raise` stands before each card the worker raises for `of`. */
function raising(test: TestContext, of: SwarmId, raise: (ask: Ask, writes: Writes, ctx: Call) => Promise<unknown>) {
	const { host } = s.h;
	const root = host.root.bind(host);
	const mock = test.mock.method(host, "root", (act: (ctx: Call) => Promise<unknown>, from: Context) =>
		root(async (ctx) => {
			const get = ctx.get.bind(ctx) as (contract: { name: string }, params: unknown) => Promise<object>;
			const seen = async (contract: { name: string }, params: unknown) => {
				const ref = await get(contract, params);
				if (contract.name !== SessionRequestWrites.name) return ref;
				const writes = ref as Writes;
				return {
					raise: (ask: Ask, ctx: Call) =>
						ask.input.swarm === of ? raise(ask, writes, ctx) : writes.raise(ask, ctx),
					withdraw: (args: object, ctx: Call) => writes.withdraw(args, ctx),
				};
			};
			Object.defineProperty(ctx, "get", { value: seen });
			return act(ctx);
		}, from),
	);
	return { end: () => mock.mock.restore() };
}
type Ask = { input: { swarm: SwarmId }; invocation: string };
type Writes = {
	raise(ask: Ask, ctx: Call): Promise<{ request: RequestId }>;
	withdraw(args: object, ctx: Call): Promise<unknown>;
};

it("brings no card back without a run while another one can't be raised", async (test) => {
	const [swarm, failing] = [await changing(), await changing()];
	await act(swarm, submit("a"), check("a"));
	await waits(APPROVE);
	const { length } = await fresh();
	let tries = 0;
	const stubbed = raising(test, failing, async () => {
		tries++;
		throw new ChordError({ code: "unavailable", reason: "busy", message: "Not now" });
	});
	const said = test.mock.method(console, "error", () => {});
	await act(failing, submit("b"), check("b"));
	await run();
	for (const end = Date.now() + 9_000; Date.now() < end; await sleep(100, context))
		if ((await fresh()).at(-1)!.status === "open") await withdraw();
	assert.ok(tries > 3, String(tries));
	assert.ok((await fresh()).length <= length + 1, `${(await fresh()).length - length} came back`);
	stubbed.end();
	await waits(APPROVE);
	said.mock.restore();
	await remove(swarm);
	await remove(failing);
	await waits();
});

it("takes back a card it raised when another one was noted for the wait meanwhile", async (test) => {
	const swarm = await changing();
	const { durable } = await s.h.harness(context);
	let other: RequestId | undefined;
	const stubbed = raising(test, swarm, async (ask, writes, ctx) => {
		const invocation = "123456";
		other = (await writes.raise({ ...ask, invocation }, ctx)).request;
		await durable.commit(async (tx) => {
			for (const one of Object.values((await tx.doc(WaitsDoc)).waits))
				if (one.swarm === swarm) Object.assign(one, { invocation, request: other });
		}, context);
		return writes.raise(ask, ctx);
	});
	await act(swarm, submit("c"), check("c"));
	await waits(APPROVE);
	stubbed.end();
	const open = (await fresh()).filter(({ status }) => status === "open");
	assert.deepEqual(
		open.map(({ request }) => request),
		[other],
	);
	await remove(swarm);
	await waits();
	assert.deepEqual(s.h.errors, []);
});
