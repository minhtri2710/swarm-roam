// The plan card, drawn by Pi's own card in a page on a real server: what it offers, and what a press on it does.
// roam-test: plugins node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider
import assert from "node:assert/strict";
import { it } from "node:test";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { RequestCard } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { type Plan, type SwarmId, SwarmKind } from "../contract.ts";
import { type Act, act, talkedIn } from "./board.node.ts";
import { approvalsTold, endOf, raised } from "./card.node.ts";

const PLAN: Plan = {
	goal: "Ship the importer",
	members: [
		{ name: "ann", brief: "Write the parser", worktree: true },
		{ name: "bob", brief: "Write the docs" },
		{ name: "vera", brief: "Check both", verifier: true },
	],
};
const BY = { kind: "plugin", plugin: ids.plugin("beowulf.swarm") } as const;

/** `cards` drawings of the card of the plan with revision 1, after `acts` on the swarm. */
async function opened(acts: readonly Act[] = [], as: "participant" | "viewer" = "participant", cards = 1) {
	const page = await componentPage({
		as,
		builtIns: ["things", "transcript", "mentions", "preferences", "subagents", "sessions"],
	});
	const session = await talkedIn(page.team);
	const thing = (await page.things.make({
		kind: SwarmKind.name,
		workspace: session,
		name: "Importer",
		input: PLAN,
		by: BY,
	})) as SwarmId;
	const { request, conversation, entry } = await raised(session, thing, 1);
	await act(session, thing, acts);
	const at = { session: sessionOf(session)!, conversation, entry };
	page.render(
		<div>
			{Array.from({ length: cards }, (_, n) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: they are all the same
				<RequestCard at={at} key={n} request={request} />
			))}
		</div>,
	);
	await page.loaded();
	return { page, session, request, now: (...more: Act[]) => act(session, thing, more) };
}
const approves = (from: ComponentPage) => from.calls.log.filter(({ method }) => method === "approve").length;
const button = (from: ComponentPage, name: string) => from.screen.queryByRole("button", { name });

it("shows the plan, and approves the revision it shows", async () => {
	const { page: at, session, request } = await opened();
	await at.screen.findByText(/Write the parser/);
	await at.user.click(await at.screen.findByRole("button", { name: "Approve and start" }));
	await waitFor(async () => assert.equal(await endOf(request), "Approved"));
	assert.equal(await approvalsTold(session), 1);
	await waitFor(() => assert.equal(button(at, "Approve and start"), null));
});

it("approves nothing from a card whose plan changed, and leaves Open", async () => {
	const { page: at, session, request, now } = await opened();
	await at.screen.findByRole("button", { name: "Approve and start" });
	await now(["plan", { ...PLAN, goal: "Ship it all" }]);
	await at.screen.findByText("The plan changed. Read it on the board.");
	assert.equal(button(at, "Approve and start"), null);
	assert.ok(button(at, "Open the board"));
	assert.deepEqual([approves(at), await approvalsTold(session), await endOf(request)], [0, 0, "open"]);
});

for (const [gone, acts] of [
	["planned anew", [["plan", PLAN]]],
	["approved", [["approve", { revision: 1 }]]],
	["finished", [["finish", { summary: "Not needed" }]]],
] as [string, Act[]][])
	it(`offers no Approve on a card left open whose plan was ${gone} meanwhile`, async () => {
		const { page: at } = await opened(acts);
		await at.screen.findByRole("button", { name: "Open the board" });
		assert.equal(button(at, "Approve and start"), null);
	});

it("starts the members once when two cards are pressed at once", async () => {
	const { page: at, session, request } = await opened([], "participant", 2);
	await waitFor(() => assert.equal(at.screen.getAllByRole("button", { name: "Approve and start" }).length, 2));
	for (const one of at.screen.getAllByRole("button", { name: "Approve and start" })) one.click();
	await waitFor(async () => assert.equal(await endOf(request), "Approved"));
	await at.loaded();
	assert.deepEqual([approves(at), await approvalsTold(session)], [2, 1]);
});

it("closes on Not now, and the plan keeps waiting", async () => {
	const { page: at, session, request } = await opened();
	await at.user.click(await at.screen.findByRole("button", { name: "Not now" }));
	await waitFor(async () => assert.equal(await endOf(request), "Not now"));
	await at.screen.findByText("Only the card is closed. The board still has the plan.");
	assert.equal(at.screen.queryByText(/Declined/), null);
	assert.deepEqual([approves(at), await approvalsTold(session)], [0, 0]);
});

it("offers nothing to someone who may not approve on the board", async () => {
	const { page: at } = await opened([], "viewer");
	await at.loaded();
	assert.equal(button(at, "Approve and start"), null);
	assert.equal(button(at, "Not now"), null);
});
