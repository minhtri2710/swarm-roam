// The card of a change or a workflow that waits, raised by the session's own worker and drawn by Pi's card on a real server.
// roam-test: plugins node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, Request, sessionOf, withTicks } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { PageView, RequestCard, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { type Stage, type SwarmId, SwarmKind } from "../contract.ts";
import { type Act, act, talkedIn } from "./board.node.ts";
import { endOf, waitRaised } from "./card.node.ts";

const PLAN = { goal: "Ship the importer", members: [{ name: "vera", brief: "Check it", verifier: true }] };
const BY = { kind: "plugin", plugin: ids.plugin("beowulf.swarm") } as const;
const STAGES: Stage[] = [
	{
		name: "Push",
		by: "anyone",
		commands: ["git push origin HEAD:main"],
		waits: true,
		approval: true,
		onFail: "retry",
	},
];
const COMMIT = {
	...{ sha: "a".repeat(40), lines: 1, contains: [], repo: "/work/importer", by: "ann", conversation: "2" },
	...{ pushes: [{ address: "https://example.com/importer", id: "o" }], settings: { id: "s", keys: [], odd: [] } },
};
const PROPOSED: Act[] = [
	["approve", { revision: 1 }],
	["propose", { name: "Release", stages: STAGES, why: "One way", by: "coordinator" }],
];
const WAITING: Act[] = [
	...PROPOSED,
	["decideWorkflow", { name: "Release", version: 1, accept: true }],
	["openChange", { title: "Stop button", folder: "/work/importer", after: [], workflow: "Release" }],
	["submit", { change: 1, ...COMMIT }],
];
/** A wait that fails by itself. */
const SOON = { timeout: 10_000 };
/** Longer than the board's buttons take no press after they changed. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 900));

async function opened(acts = WAITING, language = "en") {
	const page = await componentPage({
		as: "owner",
		// Pi's own texts have no Vietnamese: those stay English.
		...(language === "en" ? {} : { expectErrors: "texts of Pi without this language" }),
		language,
		builtIns: ["things", "transcript", "mentions", "preferences", "subagents", "sessions"],
	});
	const session = await talkedIn(page.team);
	const made = { kind: SwarmKind.name, workspace: session, name: "Importer", input: PLAN, by: BY };
	const thing = (await page.things.make(made)) as SwarmId;
	const now = (...more: Act[]) => act(session, thing, more);
	await now(...acts);
	const { request, conversation, entry } = await waitRaised(session);
	const at = { session: sessionOf(session)!, conversation, entry };
	/** The card, and the board in its place once that is opened. */
	function Page() {
		const shown = usePageView();
		if (shown.kind === "target") return <PageView current page={shown} />;
		return (
			<div data-test-card="">
				<RequestCard at={at} request={request} />
			</div>
		);
	}
	page.render(<Page />);
	await page.loaded();
	return { page, thing, request, now };
}
const buttons = () => [...document.querySelectorAll("[data-swarm-wait] button")].map((one) => one.textContent);
const decisions = (page: ComponentPage) =>
	page.calls.log.filter(
		({ contract, method }) =>
			(contract === SwarmKind.name && method !== "mount") || (contract === Request.name && method === "answer"),
	);
const middle = (one: Element) => {
	const { left, top, width, height } = one.getBoundingClientRect();
	return { x: left + width / 2, y: top + height / 2 };
};

it("says only what kind of thing waits, leads to the tab that has it, and closes once that is decided", async () => {
	const { page, thing, request, now } = await opened();
	await page.screen.findByText("A change waits for your approval.", {}, SOON);
	const text = document.querySelector("[data-test-card]")!.textContent!;
	for (const secret of [PLAN.goal, "Stop button", "aaaaaaa", "Push"]) assert.ok(!text.includes(secret), secret);
	await page.user.click(await page.screen.findByRole("button", { name: "Open the board" }, SOON));
	await waitFor(() => assert.ok(location.pathname.endsWith(`/t/${thing}`), location.pathname), SOON);
	await page.screen.findByRole("button", { name: "Approve Push" }, SOON);
	assert.deepEqual(decisions(page), []);
	assert.equal(await endOf(request), "open");
	await now(["dropChange", { change: 1, stage: "Push", commit: COMMIT.sha, seen: 0, needs: "approval", lost: [] }]);
	await waitFor(async () => assert.equal(await endOf(request), "closed"), SOON);
	history.back();
	await waitFor(() => assert.notEqual(document.querySelector("[data-test-card]"), null), SOON);
	assert.deepEqual(buttons(), []);
});

for (const [width, name, acts] of [
	[380, "Approve Push", WAITING],
	[1280, "Approve Push", WAITING],
	[380, "Accept", PROPOSED],
	[1280, "Accept", PROPOSED],
] as const)
	it(`decides nothing by a double press that lands on ${name}, ${width} wide`, async () => {
		const { page } = await opened([...acts]);
		await page.setViewport({ width, height: 800, phone: width === 380 });
		const button = (named: string) => page.screen.findByRole("button", { name: named }, SOON);
		await page.user.click(await button("Open the board"));
		const deciding = await button(name);
		deciding.scrollIntoView({ block: "center" });
		const there = middle(deciding);
		await settled();
		history.back();
		const from = middle(await button("Open the board"));
		// Where the button of the board it opens will be.
		document.querySelector<HTMLElement>("[data-test-card]")!.style.transform =
			`translate(${there.x - from.x}px, ${there.y - from.y}px)`;
		await page.user.mouse.move(await button("Open the board"));
		for (let press = 0; press < 2; press++) {
			await page.user.mouse.down();
			await page.user.mouse.up();
			if (press === 0) await button(name);
		}
		await page.loaded();
		assert.deepEqual(decisions(page), []);
	});

for (const written of [false, true])
	for (const ms of [0, 50, 100, 200])
		it(`opens the board at the first touch held ${ms} ms${written ? " while an answer moves the card up" : ""}`, async () => {
			const { page, thing } = await opened();
			await page.setViewport({ width: 380, height: 800, phone: true });
			const root = document.querySelector<HTMLElement>("#root")!;
			let above = 400;
			const line = () => {
				above -= 24;
				root.style.paddingTop = `${above}px`;
			};
			line();
			const open = await page.screen.findByRole("button", { name: "Open the board" }, SOON);
			const lines = written ? setInterval(line, 300) : undefined;
			try {
				await settled();
				await page.user.mouse.move(open);
				await page.user.mouse.down();
				await new Promise((resolve) => setTimeout(resolve, ms));
				await page.user.mouse.up();
				await waitFor(() => assert.ok(location.pathname.endsWith(`/t/${thing}`), location.pathname), SOON);
			} finally {
				clearInterval(lines);
			}
			assert.deepEqual(decisions(page), []);
		});

it("speaks Vietnamese", async () => {
	const { page } = await opened(PROPOSED, "vi");
	await page.screen.findByText("Swarm đang chờ", {}, SOON);
	await page.screen.findByText("Một quy trình được đề xuất đang chờ quyết định.", {}, SOON);
	await page.screen.findByRole("button", { name: "Mở bảng" }, SOON);
});

it("fits a phone, with a button a finger can press", async () => {
	const { page } = await opened();
	await page.setViewport({ width: 380, height: 800, phone: true });
	const open = await page.screen.findByRole("button", { name: "Open the board" }, SOON);
	const { left, right, height } = open.getBoundingClientRect();
	assert.ok(left >= 0 && right <= 380 && height >= 44, JSON.stringify({ left, right, height }));
	assert.ok(document.documentElement.scrollWidth <= 380, String(document.documentElement.scrollWidth));
});

it("says after a Decline that only the card is closed", async () => {
	const { page, request } = await opened();
	await page.host.root(async (ctx) => {
		await withTicks(await ctx.get(Request, { request }), "respond")!.decline({}, ctx);
	}, BACKGROUND_CONTEXT);
	await page.screen.findByText("Only the card is closed. The decision is made on the board.", {}, SOON);
	assert.deepEqual(buttons(), []);
});
