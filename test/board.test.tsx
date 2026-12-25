// The board on page stand-ins: approve, edit and stop, its bees, its tabs, and what each shows.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { beeOf, coordinatorBee } from "../bee.tsx";
import { BOARD_READ, Board } from "../board.tsx";
import { SwarmKind, type SwarmState } from "../contract.ts";
import { linesOf } from "../graph.tsx";

const pi = ids.workspace("pi");
const thing = ids.thing("s1", SwarmKind);
const PLAN: SwarmState = {
	revision: 3,
	goal: "Ship the importer",
	approved: false,
	members: [
		{ name: "ann", brief: "Write the parser", worktree: true },
		{ name: "bob", brief: "Write the docs" },
		{ name: "vera", brief: "Check both", verifier: true },
	],
	tasks: [],
	notes: [],
};
const by = "vera";

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

function Shown() {
	const held = useThing(SwarmKind, pi, thing, BOARD_READ);
	return held.kind === "ready" ? (
		<Board {...({ held: held.held, thing, workspace: pi } as Parameters<typeof Board>[0])} />
	) : null;
}

async function opened(state: SwarmState, ticks: ("read" | "decide")[] = ["decide"]) {
	const swarm = standInValue(state);
	page = await pageStandIns(
		{
			builtIns: ["things", "transcript", "mentions", "preferences", "subagents", "sessions"],
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing, kind: SwarmKind.name, name: "Importer", ticks }],
			},
			serve: [
				standIn(
					SwarmKind,
					({ self, answer }) =>
						({
							swarm: () => swarm.watch(self),
							approve: (args: never, ctx: never) => answer("approve", args, ctx),
							edit: (args: never, ctx: never) => answer("edit", args, ctx),
							stop: (args: never, ctx: never) => answer("stop", args, ctx),
						}) as never,
				),
			],
			answers: () => null,
		},
		context,
	);
	page.render(<Shown />);
	return { page, swarm };
}
const calls = (from: PageStandIns, method: string) =>
	from.log.calls.filter((call) => call.method === method).map((call) => call.args);

it("shows a draft plan, and approves the revision shown", async () => {
	const { page: at, swarm } = await opened(PLAN);
	await at.screen.findByText("Ship the importer");
	assert.ok(at.screen.getByText("Write the parser"));
	await at.user.click(at.screen.getByRole("button", { name: "Approve and start" }));
	await waitFor(() => assert.deepEqual(calls(at, "approve"), [{ revision: 3 }]));
	swarm.set({ ...PLAN, approved: true });
	await at.user.click(await at.screen.findByRole("button", { name: "Stop members" }));
	await waitFor(() => assert.deepEqual(calls(at, "stop"), [{ conversations: [] }]));
});

it("edits the plan: a brief, a worktree, a member less", async () => {
	const { page: at } = await opened(PLAN);
	await at.user.click(await at.screen.findByRole("button", { name: "Edit plan" }));
	const brief = at.screen.getByLabelText("Brief of ann");
	await at.user.clear(brief);
	await at.user.type(brief, "Write it well");
	await at.user.click(at.screen.getAllByRole("checkbox")[0]!);
	await at.user.click(at.screen.getByRole("button", { name: "Remove bob" }));
	await at.user.click(at.screen.getByRole("button", { name: "Save plan" }));
	await waitFor(() =>
		assert.deepEqual(calls(at, "edit"), [
			{
				revision: 3,
				plan: {
					goal: "Ship the importer",
					members: [
						{ name: "ann", brief: "Write it well" },
						{ name: "vera", brief: "Check both", verifier: true },
					],
				},
			},
		]),
	);
	assert.ok(await at.screen.findByRole("button", { name: "Edit plan" }));
});

it("keeps what a person typed when the plan changes meanwhile, and saves for the revision they read", async () => {
	const { page: at, swarm } = await opened(PLAN);
	await at.user.click(await at.screen.findByRole("button", { name: "Edit plan" }));
	const goal = () => at.screen.getByLabelText<HTMLTextAreaElement>("Goal");
	await at.user.type(goal(), " today");
	swarm.set({ ...PLAN, revision: 4, goal: "Another" });
	await new Promise((done) => setTimeout(done, 50));
	assert.equal(goal().value, "Ship the importer today");
	await at.user.click(at.screen.getByRole("button", { name: "Save plan" }));
	await waitFor(() => assert.equal((calls(at, "edit")[0] as { revision: number }).revision, 3));
});

it("shows the board's tasks, posts and merged result, without buttons to a reader", async () => {
	const failed = { sha: "abcdef1234", pass: false, by, at: 1, command: "npm test", exitCode: 1, output: "2 failed" };
	const { page: at } = await opened(
		{
			...PLAN,
			approved: true,
			tasks: [
				{ id: "parser", title: "Parse", owner: "ann", status: "in_progress", verdict: failed },
				{ id: "docs", title: "Document", owner: "bob", status: "open", after: ["parser"] },
			],
			integration: {
				branch: "swarm/x/integration",
				sha: "fedcba9876",
				verdict: { ...failed, sha: "fedcba9876", pass: true },
			},
			notes: [
				{ n: 7, by: "ann", to: ["bob", "vera"], at: 1, text: "The format has no header" },
				{ n: 8, by: "vera", to: ["ann"], at: 2, text: "Failed" },
			],
		},
		["read"],
	);
	await at.screen.findByText("Failed at abcdef1 (vera)");
	assert.match(at.screen.getByText(/npm test/).textContent!, /exit 1\)\n2 failed/);
	assert.ok(at.screen.getByText("open · bob · after parser"));
	assert.ok(at.screen.getByText("Passed at fedcba9 (vera)"));
	assert.ok(at.screen.getByText("Tasks: 0 of 2 done"));
	const posts = [...document.querySelectorAll("[data-swarm-post]")].map((post) => post.textContent);
	assert.match(posts[0]!, /not started@ann → @bob @vera#7 · .*The format has no header/);
	assert.match(posts[1]!, /@vera → @ann#8/);
	assert.equal(at.screen.queryAllByRole("button").length, 0);
});

it("colours a bee by what its member does, in words too", async () => {
	const draft = { approved: false };
	const running = { approved: true };
	assert.deepEqual(
		[beeOf(draft, undefined), beeOf(running, undefined), beeOf(draft, "stopped"), beeOf(running, "busy")],
		["approval", "new", "stopped", "working"],
	);
	assert.deepEqual([beeOf(running, "idle"), beeOf(running, "failed")], ["idle", "failed"]);
	assert.deepEqual(
		[coordinatorBee(draft, "idle"), coordinatorBee(draft, "busy"), coordinatorBee(running, "idle")],
		["approval", "working", "idle"],
	);
	const { page: at } = await opened(PLAN);
	await at.screen.findByText("Ship the importer");
	assert.equal(at.screen.getAllByText("needs approval").length, 4);
	const bees = [...document.querySelectorAll("[data-bee]")];
	assert.ok(bees.every((bee) => bee.getAttribute("aria-hidden") === "true"));
	assert.deepEqual(new Set(bees.map((bee) => bee.getAttribute("data-bee"))), new Set(["approval"]));
});

it("opens a draft on Members and a running swarm on Board, until a person picks a tab", async () => {
	const { page: at, swarm } = await opened(PLAN);
	const shown = () => at.screen.getByRole("tab", { selected: true }).textContent;
	await at.screen.findByText("Ship the importer");
	assert.equal(shown(), "Members");
	swarm.set({ ...PLAN, approved: true });
	await waitFor(() => assert.equal(shown(), "Board"));
	await at.user.click(at.screen.getByRole("tab", { name: "Graph" }));
	assert.equal(shown(), "Graph");
	swarm.set(PLAN);
	await at.screen.findByRole("button", { name: "Approve and start" });
	assert.equal(shown(), "Graph");
});

it("draws who posted to whom, thicker with more posts, and says it in words", async () => {
	const said = (n: number, from: string, to: string[]) => ({ n, by: from, to, at: n, text: "x" });
	const notes = [
		said(1, "ann", ["bob"]),
		said(2, "ann", ["bob", "vera"]),
		said(3, "bob", ["ann"]),
		said(4, "bob", []),
	];
	assert.deepEqual(linesOf(notes), [
		{ from: "ann", to: "bob", count: 2 },
		{ from: "ann", to: "vera", count: 1 },
		{ from: "bob", to: "ann", count: 1 },
	]);
	const { page: at } = await opened({ ...PLAN, approved: true, notes });
	await at.user.click(await at.screen.findByRole("tab", { name: "Graph" }));
	assert.ok(at.screen.getByText("@ann → @bob: 2 posts"));
	assert.ok(at.screen.getByText("@bob → @ann: 1 post"));
	const widths = [...document.querySelectorAll("path[marker-end]")].map((line) => line.getAttribute("stroke-width"));
	assert.deepEqual(widths, ["3", "1.5", "1.5"]);
});

it("points a line at whom it is for, however close the bees are", async () => {
	const names = Array.from({ length: 16 }, (_, index) => `m${index}`);
	const members = names.map((name) => ({ name, brief: "x" }));
	const notes = names.map((name, n) => ({ n, by: name, to: [names[n + 1] ?? "coordinator"], at: n, text: "x" }));
	const { page: at } = await opened({ ...PLAN, members, notes });
	await at.user.click(await at.screen.findByRole("tab", { name: "Graph" }));
	const spots = [...document.querySelectorAll<HTMLElement>("[style*=inset-block-start]")].map(({ style }) => ({
		x: Number.parseFloat(style.insetInlineStart) * 4,
		y: (Number.parseFloat(style.insetBlockStart) * 850) / 100,
	}));
	const lines = [...document.querySelectorAll("path[marker-end]")];
	assert.deepEqual([spots.length, lines.length], [17, 16]);
	for (const [index, line] of lines.entries()) {
		const [x1, y1, , , x2, y2] = line
			.getAttribute("d")!
			.match(/-?[\d.]+(e-\d+)?/g)!
			.map(Number);
		const [from, to] = [spots[index + 1]!, spots[(index + 2) % 17]!];
		assert.ok((x2! - x1!) * (to.x - from.x) + (y2! - y1!) * (to.y - from.y) > 0, `line ${index}`);
	}
});

it("folds a long post", async () => {
	const text = "a long line ".repeat(40).trim();
	const { page: at } = await opened({
		...PLAN,
		approved: true,
		notes: [{ n: 1, by: "ann", to: [], at: 1, text }],
	});
	const button = await at.screen.findByRole("button", { name: "Show all" });
	await at.user.click(button);
	assert.equal(at.screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded"), "true");
});
