// The board on page stand-ins: approve, edit and stop, and what it shows of members, tasks and checks.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { BOARD_READ, Board } from "../board.tsx";
import { SwarmKind, type SwarmState } from "../contract.ts";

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

it("shows tasks with their check, the merged result and notes, without buttons to a reader", async () => {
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
			notes: [{ by: "ann", at: 1, text: "The format has no header" }],
		},
		["read"],
	);
	await at.screen.findByText("Failed at abcdef1 (vera)");
	assert.match(at.screen.getByText(/npm test/).textContent!, /exit 1\)\n2 failed/);
	assert.ok(at.screen.getByText("open · bob · after parser"));
	assert.ok(at.screen.getByText("Passed at fedcba9 (vera)"));
	assert.ok(at.screen.getByText(/no header/));
	assert.equal(at.screen.queryAllByRole("button").length, 0);
});
