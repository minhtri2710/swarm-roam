// The plan card, drawn by Pi's own card in a page on a real server: what it offers, and what a press on it does.
// roam-test: plugins node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, Request, type RequestId, sessionOf, withTicks } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { RequestCard } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { type Plan, type SwarmId, SwarmKind } from "../contract.ts";
import { type Act, act, talkedIn } from "./board.node.ts";
import { agentOf, approvalsTold, endOf, makePrivate, raised } from "./card.node.ts";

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
async function opened(acts: readonly Act[] = [], as: "participant" | "viewer" = "participant", cards = 1, plan = PLAN) {
	const page = await componentPage({
		as,
		builtIns: ["things", "transcript", "mentions", "preferences", "subagents", "sessions"],
	});
	const session = await talkedIn(page.team);
	const thing = (await page.things.make({
		kind: SwarmKind.name,
		workspace: session,
		name: "Importer",
		input: plan,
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
	await settled();
	return { thing, page, session, request, now: (...more: Act[]) => act(session, thing, more) };
}
/** Longer than the card takes no press after what it offers changed. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 900));
/** A wait that fails by itself. */
const SOON = { timeout: 5_000 };
const approves = (from: ComponentPage) => from.calls.log.filter(({ method }) => method === "approve").length;
const button = (from: ComponentPage, name: string) => from.screen.queryByRole("button", { name });

it("shows the plan, and approves the revision it shows", async () => {
	const { page: at, session, request } = await opened();
	await at.screen.findByText("Ship the importer");
	await at.screen.findByText(/Write the parser/);
	await at.user.click(await at.screen.findByRole("button", { name: "Approve and start" }));
	await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
	assert.equal(await approvalsTold(session), 1);
	await waitFor(() => assert.equal(button(at, "Approve and start"), null), SOON);
});

it("shows the plan no longer to a person who may not open the session any more", async () => {
	const { page: at, session } = await opened();
	await at.screen.findByText("Ship the importer");
	await makePrivate(sessionOf(session)!);
	await waitFor(() => assert.equal(at.screen.queryByText("Ship the importer"), null), SOON);
	assert.deepEqual([button(at, "Approve and start"), button(at, "Open the board")], [null, null]);
	assert.doesNotMatch(document.body.innerHTML, /importer|@ann|Write the parser/);
});

it("fits a long goal on a phone", async () => {
	const { page: at } = await opened([], "participant", 1, { ...PLAN, goal: "x".repeat(4_000) });
	await at.setViewport({ width: 380, height: 800, phone: true });
	const text = await at.screen.findByText("x".repeat(4_000), {}, SOON);
	assert.ok(text.scrollWidth <= text.clientWidth, "no word runs out of the card");
	const { left, right } = (
		await at.screen.findByRole("button", { name: "Approve and start" }, SOON)
	).getBoundingClientRect();
	assert.ok(left >= 0 && right <= 380, JSON.stringify({ left, right }));
	assert.ok(document.documentElement.scrollWidth <= 380, String(document.documentElement.scrollWidth));
});

it("keeps Approve near on a phone under a long goal, which opens whole before it is approved", async () => {
	const goal = Array.from({ length: 200 }, (_, n) => `Line ${n} of it.`).join("\n");
	const { page: at, request } = await opened([], "participant", 1, { ...PLAN, goal });
	await at.setViewport({ width: 380, height: 800, phone: true });
	await settled();
	const approve = await at.screen.findByRole("button", { name: "Approve and start" }, SOON);
	const bottom = () => Math.round(approve.getBoundingClientRect().bottom);
	assert.ok(bottom() <= 800, `Approve ends at ${bottom()}`);
	const text = at.screen.getByText(/Line 199 of it/);
	assert.equal(text.textContent, goal);
	const more = at.screen.getByRole("button", { name: "Show all" });
	assert.ok(more.getBoundingClientRect().height >= 44);
	await at.user.click(more);
	assert.equal(text.scrollHeight, text.clientHeight, "all of it shows");
	assert.ok(bottom() > 2000, `Approve ends at ${bottom()}`);
	// Folding brings the buttons up, under what may be the second press of a double one.
	const less = at.screen.getByRole("button", { name: "Show less" });
	await settled();
	less.click();
	await at.loaded();
	approve.click();
	await settled();
	assert.deepEqual([approves(at), await endOf(request)], [0, "open"]);
	await at.user.click(approve);
	await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
});

it("offers Show all also for a goal that grows longer once the page's font is loaded", async () => {
	const goal = Array.from({ length: 4 }, (_, n) => `Line ${n} of it`).join("\n");
	const { page: at } = await opened([], "participant", 1, { ...PLAN, goal });
	const text = await at.screen.findByText(/Line 3 of it/, {}, SOON);
	assert.equal(button(at, "Show all"), null);
	text.style.wordSpacing = "60rem";
	assert.ok(text.scrollHeight > text.clientHeight + 1, "cut, in a box as high as before");
	document.fonts.dispatchEvent(new Event("loadingdone"));
	await at.screen.findByRole("button", { name: "Show all" }, SOON);
});

it("approves nothing from a card whose plan changed, and leaves Open", async () => {
	const { page: at, session, request, now } = await opened();
	await at.screen.findByRole("button", { name: "Approve and start" });
	await now(["plan", { ...PLAN, goal: "Ship it all" }]);
	await at.screen.findByText("The plan changed or was stopped since. Read it on the board.", {}, SOON);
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
	await waitFor(() => assert.equal(at.screen.getAllByRole("button", { name: "Approve and start" }).length, 2), SOON);
	for (const one of at.screen.getAllByRole("button", { name: "Approve and start" })) one.click();
	await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
	await at.loaded();
	assert.deepEqual([approves(at), await approvalsTold(session)], [2, 1]);
});

it("closes on Not now, and the plan keeps waiting", async () => {
	const { page: at, session, request } = await opened();
	await at.user.click(await at.screen.findByRole("button", { name: "Not now" }));
	await waitFor(async () => assert.equal(await endOf(request), "Not now"), SOON);
	await at.screen.findByText("Only the card is closed. The board still has the plan.", {}, SOON);
	assert.equal(at.screen.queryByText(/Declined/), null);
	assert.deepEqual([approves(at), await approvalsTold(session)], [0, 0]);
});

it("offers nothing to someone who may not approve on the board", async () => {
	const { page: at } = await opened([], "viewer");
	await at.loaded();
	assert.equal(button(at, "Approve and start"), null);
	assert.equal(button(at, "Not now"), null);
});

it("approves nothing when the plan changes just as the button is pressed, and says so", async () => {
	const { page: at, session, thing, request, now } = await opened();
	const approve = await at.screen.findByRole("button", { name: "Approve and start" });
	// Pressed once the page has the new plan and before the card shows it.
	const pressed = at.host.root(async (ctx) => {
		const held = await ctx.get(SwarmKind.contract, { workspace: session, thing });
		const watch = await withTicks(held, "read")!.swarm.watch(ctx);
		await new Promise<void>((done) => {
			watch.start(async (call) => {
				if (call.kind !== "value" || call.value.revision !== 2) return;
				assert.ok(approve.isConnected, "the card still shows the plan before");
				approve.click();
				done();
			});
		});
	}, BACKGROUND_CONTEXT);
	await now(["plan", { ...PLAN, goal: "Ship it all" }]);
	await pressed;
	await at.screen.findByText("The plan changed or was stopped since. Read it on the board.", {}, SOON);
	await at.screen.findByText("The plan changed since you opened it. Read it again.", {}, SOON);
	assert.deepEqual(
		at.calls.log.filter(({ method }) => method === "approve").map(({ args }) => args),
		[[{ revision: 1 }]],
	);
	assert.deepEqual([await approvalsTold(session), await endOf(request)], [0, "open"]);
	assert.equal(button(at, "Approve and start"), null);
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
for (const how of ["mouse", "mouse on a phone", "Enter"] as const)
	for (const gap of [0, 60, 120, 250, 350, 500, 700])
		it(`approves once and does nothing else on a double press, ${how}, ${gap} ms apart`, async () => {
			const { page: at, session, request } = await opened();
			if (how === "mouse on a phone") {
				await at.setViewport({ width: 390, height: 844, phone: true });
				// Getting narrower moved "Not now" sideways, below the others.
				await wait(1000);
			}
			const approve = await at.screen.findByRole("button", { name: "Approve and start" });
			const moves = at.moves.length;
			const here = approve.getBoundingClientRect().toJSON();
			if (how === "Enter") approve.focus();
			else await at.user.mouse.move(approve);
			for (const next of [gap, 0]) {
				if (how === "Enter") await at.user.keyboard("{Enter}");
				else {
					await at.user.mouse.down();
					await at.user.mouse.up();
				}
				assert.deepEqual(approve.getBoundingClientRect().toJSON(), here, "the button keeps its place");
				await wait(next);
			}
			await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
			assert.deepEqual([approves(at), await approvalsTold(session), at.moves.length], [1, 1, moves]);
		});

it("approves nothing for someone who may not write to the agent, and says why", async () => {
	const { page: at, session, request } = await opened();
	const thing = await agentOf(session);
	const party = { kind: "person", person: at.person } as const;
	await at.things.setRole({ workspace: session, thing, party, role: "viewer", source: BY, by: BY });
	await at.loaded();
	await settled();
	await at.user.click(await at.screen.findByRole("button", { name: "Approve and start" }));
	await at.screen.findByText("You may not write to this session's agent.", {}, SOON);
	assert.deepEqual([approves(at), await approvalsTold(session), await endOf(request)], [1, 0, "open"]);
});

it("approves nothing from an old card after Approve and Stop on the board, and says why", async () => {
	const { page: at, session, request, now } = await opened();
	await at.screen.findByRole("button", { name: "Approve and start" }, SOON);
	await now(["approve", { revision: 1 }], ["stop", { conversations: [] }]);
	await at.screen.findByText("The plan changed or was stopped since. Read it on the board.", {}, SOON);
	assert.equal(button(at, "Approve and start"), null);
	assert.deepEqual([approves(at), await approvalsTold(session), await endOf(request)], [0, 1, "open"]);
});

it("shows what is approved: each member's place, model or level, and whole brief", async () => {
	const model = { provider: ids.thing("faux"), model: ids.model("faux-1"), thinking: "off" } as const;
	const [ann, bob, vera] = PLAN.members;
	const members = [{ ...ann!, level: "hard" as const }, { ...bob!, model: model as never }, vera!];
	const { page: at } = await opened([], "participant", 1, { ...PLAN, members });
	await at.screen.findByText("Open a member to read its whole brief.", {}, SOON);
	for (const words of ["own branch · hard level", "shared folder · faux-1", "verifier · shared folder"])
		assert.ok(at.screen.getByText(words), words);
});

it("gives a finger 44 pixels, and shows the members as a list without dots", async () => {
	const { page: at } = await opened();
	const heights = () =>
		[...document.querySelectorAll("[data-swarm-card] :is(button, summary)")].map((one) =>
			Math.round(one.getBoundingClientRect().height),
		);
	await at.setViewport({ width: 1280, height: 900, phone: false });
	assert.equal(heights().length, 6);
	assert.ok(
		heights().every((height) => height < 44),
		heights().join(),
	);
	await at.setViewport({ width: 390, height: 844, phone: true });
	assert.ok(
		heights().every((height) => height >= 44),
		heights().join(),
	);
	const list = at.screen.getByRole("list");
	assert.equal(getComputedStyle(list).listStyleType, "none");
	assert.equal(at.screen.getAllByRole("listitem").length, 3);
});

it("decides nothing by a press meant for the button that was there, whatever moved them", async () => {
	const { page: at, request } = await opened();
	const approve = await at.screen.findByRole("button", { name: "Approve and start" });
	const open = await at.screen.findByRole("button", { name: "Open the board" });
	const root = document.querySelector<HTMLElement>("#root")!;
	root.style.width = "600px";
	await settled();
	const press = async () => {
		await at.user.mouse.down();
		await at.user.mouse.up();
	};
	const apart = approve.getBoundingClientRect().x - open.getBoundingClientRect().x;
	for (const [how, value] of [
		["marginLeft", `${-apart}px`],
		["transform", `translateX(${-apart}px)`],
	] as const) {
		await at.user.mouse.move(open);
		await wait(150);
		root.style[how] = value;
		await wait(150);
		await press();
		await settled();
		assert.deepEqual([approves(at), await endOf(request)], [0, "open"], how);
		root.style[how] = "";
		await settled();
	}
	await at.user.mouse.move(approve);
	await press();
	await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
});

/** The card on a phone with room above it, and what moves it up by a line of 24 pixels, as an answer below it does. */
async function onPhone() {
	const from = await opened();
	await from.page.setViewport({ width: 380, height: 800, phone: true });
	const root = document.querySelector<HTMLElement>("#root")!;
	let above = 450;
	const line = (by = 24) => {
		above -= by;
		root.style.paddingTop = `${above}px`;
	};
	line(0);
	await settled();
	/** Moves the card so that `one` comes where `there` is. */
	const bring = (one: HTMLElement, there: HTMLElement) => {
		const [now, then] = [one.getBoundingClientRect(), there.getBoundingClientRect()];
		const { m41, m42 } = new DOMMatrix(getComputedStyle(root).transform);
		const [x, y] = [then.left + then.width / 2 - now.left - now.width / 2, then.top - now.top];
		root.style.transform = `translate(${m41 + x}px, ${m42 + y}px)`;
	};
	const named = (name: string) => from.page.screen.getByRole("button", { name });
	const press = async () => {
		await from.page.user.mouse.down();
		await from.page.user.mouse.up();
	};
	const [open, approve, notNow] = [named("Open the board"), named("Approve and start"), named("Not now")];
	return { ...from, line, bring, press, open, approve, notNow };
}

for (const every of [300, 600])
	it(`approves within a second of taps while a line comes below it every ${every} ms`, async () => {
		const { page: at, line, press, approve, request } = await onPhone();
		const lines = setInterval(line, every);
		try {
			await wait(1000);
			const start = performance.now();
			while (approves(at) === 0 && performance.now() - start < 4000) {
				await at.user.mouse.move(approve);
				await press();
				await wait(400);
			}
			const took = Math.round(performance.now() - start);
			assert.ok(approves(at) === 1 && took < 1500, `${approves(at)} approved after ${took} ms`);
		} finally {
			clearInterval(lines);
		}
		await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
	});

it("decides nothing by a tap on Open the board as a line moves Approve there", async () => {
	const { page: at, bring, press, open, approve, request } = await onPhone();
	for (const after of [0, 100, 200]) {
		await at.user.mouse.move(open);
		bring(approve, open);
		await wait(after);
		await press();
		await settled();
		assert.deepEqual([approves(at), await endOf(request)], [0, "open"], `${after} ms after the line`);
		document.querySelector<HTMLElement>("#root")!.style.transform = "";
		await settled();
	}
});

it("decides nothing by more presses after one on Open the board, whenever Approve comes there", async () => {
	const { page: at, bring, press, open, approve, request } = await onPhone();
	await at.user.mouse.move(open);
	const first = performance.now();
	await press();
	bring(approve, open);
	for (const then of [450, 700]) {
		await wait(first + then - performance.now());
		await press();
	}
	await settled();
	assert.deepEqual([approves(at), await endOf(request)], [0, "open"]);
	await press();
	await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
});

for (const gap of [100, 250, 400])
	it(`decides nothing by a double tap on Open the board just after a line moved Approve there, ${gap} ms apart`, async () => {
		const { page: at, bring, press, open, approve, request } = await onPhone();
		await at.user.mouse.move(open);
		bring(approve, open);
		await wait(150);
		const first = performance.now();
		await press();
		await wait(first + gap - performance.now());
		await press();
		await settled();
		assert.deepEqual([approves(at), await endOf(request)], [0, "open"]);
		await press();
		await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
	});

it("has Approve first, then Open the board, then Not now, for the eye and the keyboard", async () => {
	const { page: at, open, approve, notNow } = await onPhone();
	for (const width of [320, 380, 1200]) {
		await at.setViewport({ width, height: 800, phone: width < 1200 });
		await wait(100);
		const spots = [approve, open, notNow].map((one) => one.getBoundingClientRect());
		for (const [n, spot] of spots.slice(1).entries())
			assert.ok(spot.left >= spots[n]!.right || spot.top >= spots[n]!.bottom, `${width}: ${n}`);
		assert.ok(
			spots.every(({ left, top }) => left >= spots[0]!.left && top >= spots[0]!.top),
			`${width}`,
		);
	}
	approve.focus();
	for (const next of [open, notNow]) {
		await at.user.keyboard("{Tab}");
		assert.equal(document.activeElement?.textContent, next.textContent);
	}
});

for (const by of [48, 88])
	for (const since of [50, 250])
		it(`approves by the second tap while the card moves up ${by} px every 400 ms, tapped ${since} ms after`, async () => {
			const { page: at, line, press, approve, request } = await onPhone();
			let taps = 0;
			for (let move = 0; move < 4 && approves(at) === 0; move++) {
				const start = performance.now();
				line(by);
				await wait(since);
				// The first moves only make the places another button was in.
				if (move > 0) {
					await at.user.mouse.move(approve);
					await press();
					taps++;
				}
				await wait(start + 400 - performance.now());
			}
			assert.ok(approves(at) === 1 && taps <= 2, `${approves(at)} approved, ${taps} taps`);
			await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
		});

for (const width of [380, 1200])
	it(`neither approves nor closes by a press meant for Open the board, ${width} wide`, async () => {
		const { page: at, bring, press, open, approve, notNow, request } = await onPhone();
		await at.setViewport({ width, height: 800, phone: width === 380 });
		for (const other of [approve, notNow])
			for (const [after, gap] of [
				[0, 0],
				[100, 100],
				[200, 250],
				[200, 400],
			] as const) {
				await settled();
				await at.user.mouse.move(open);
				const { left, top, width: wide, height } = open.getBoundingClientRect();
				bring(other, open);
				await wait(after);
				const under = document.elementFromPoint(left + wide / 2, top + height / 2);
				assert.equal(under?.closest("button")?.textContent, other.textContent);
				await press();
				if (gap > 0) {
					await wait(gap);
					await press();
				}
				await settled();
				const how = `${other.textContent}, ${after} ms after, ${gap} ms apart`;
				assert.deepEqual([approves(at), await endOf(request)], [0, "open"], how);
				document.querySelector<HTMLElement>("#root")!.style.transform = "";
			}
	});

for (const slow of [false, true])
	it(`takes no press for a moment after the card moved sideways, ${slow ? "slowly" : "at once"}`, async () => {
		const { page: at, press, open, approve, request } = await onPhone();
		await at.setViewport({ width: 1200, height: 800, phone: false });
		const root = document.querySelector<HTMLElement>("#root")!;
		const apart = open.getBoundingClientRect().left - approve.getBoundingClientRect().left;
		for (const after of [350, 500, 700]) {
			root.style.transform = "";
			await settled();
			await wait(1000);
			await at.user.mouse.move(open);
			for (let step = slow ? 1 : 12; step <= 12; step++) {
				root.style.transform = `translateX(${(apart * step) / 12}px)`;
				if (step < 12) await wait(100);
			}
			await wait(after);
			await press();
			await settled();
			assert.deepEqual([approves(at), await endOf(request)], [0, "open"], `${after} ms after`);
		}
		await wait(1000);
		await press();
		await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
	});

for (const every of [300, 400, 600, 800])
	it(`approves once the pause after a move sideways is over, pressed every ${every} ms`, async () => {
		const { page: at, press, open, approve, request } = await onPhone();
		await at.setViewport({ width: 1200, height: 800, phone: false });
		await settled();
		await wait(1000);
		const apart = open.getBoundingClientRect().left - approve.getBoundingClientRect().left;
		document.querySelector<HTMLElement>("#root")!.style.transform = `translateX(${apart}px)`;
		const start = performance.now();
		await at.user.mouse.move(approve);
		let then = 640;
		for (; then < 3000 && approves(at) === 0; then += every) {
			await wait(start + then - performance.now());
			await press();
			await wait(60);
		}
		// The move is noted up to 100 ms late.
		assert.equal(then - every, 640 + every);
		await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
	});

it("approves by Enter right after the card moved sideways", async () => {
	const { page: at, approve, request } = await onPhone();
	await wait(1000);
	approve.focus();
	document.querySelector<HTMLElement>("#root")!.style.transform = "translateX(40px)";
	await wait(150);
	await at.user.keyboard("{Enter}");
	await waitFor(async () => assert.equal(await endOf(request), "Approved"), SOON);
});

it("looks back as long after presses as without them", async () => {
	const { page: at, press, approve, notNow, request } = await onPhone();
	await wait(1000);
	const [from, to] = [notNow.getBoundingClientRect(), approve.getBoundingClientRect()];
	assert.ok(from.top - to.top > 20, "Not now is below Approve");
	document.querySelector<HTMLElement>("#root")!.style.transform = `translateY(${to.top - from.top}px)`;
	const start = performance.now();
	const y = to.top + to.height / 2;
	// Each too far from the one before to be its second.
	for (let n = 0; performance.now() - start < 230; n++) {
		await at.user.mouse.move({ x: n % 2 ? from.left + 6 : from.right - 6, y });
		await press();
	}
	await settled();
	assert.deepEqual([approves(at), await endOf(request)], [0, "open"]);
});

it("closes nothing by a tap for Approve up to 0.8 s after the card moved up, and closes on Not now at rest", async () => {
	const { page: at, press, approve, notNow, request } = await onPhone();
	const root = document.querySelector<HTMLElement>("#root")!;
	for (const after of [250, 350, 500, 800]) {
		root.style.transform = "";
		// Longer than what makes two moves one run.
		await wait(2000);
		const [from, to] = [notNow.getBoundingClientRect(), approve.getBoundingClientRect()];
		assert.ok(from.top - to.top > 20, "Not now is below Approve");
		const spot = { x: from.left + 6, y: to.top + to.height / 2 };
		await at.user.mouse.move(spot);
		root.style.transform = `translateY(${to.top - from.top}px)`;
		await wait(after);
		assert.equal(document.elementFromPoint(spot.x, spot.y)?.closest("button"), notNow);
		await press();
		await settled();
		assert.deepEqual([approves(at), await endOf(request)], [0, "open"], `${after} ms after`);
	}
	await wait(1500);
	await press();
	await waitFor(async () => assert.equal(await endOf(request), "Not now"), SOON);
});

/** Moves the card every 700 ms, so that Not now and Approve take turns at one spot, and presses there. */
async function onMoving() {
	const from = await onPhone();
	const { page: at, approve, notNow } = from;
	const root = document.querySelector<HTMLElement>("#root")!;
	await wait(2000);
	const [low, high] = [notNow.getBoundingClientRect(), approve.getBoundingClientRect()];
	assert.ok(low.top - high.top > 20, "Not now is below Approve");
	const spot = { x: low.left + 6, y: high.top + high.height / 2 };
	await at.user.mouse.move(spot);
	const start = performance.now();
	let moves = 0;
	/** Goes on to move `nth`, an even one, which brings Not now to the spot, and presses `after` ms later. */
	const pressAt = async (nth: number, after: number) => {
		for (; moves <= nth; moves++) {
			await wait(start + moves * 700 - performance.now());
			root.style.transform = moves % 2 === 0 ? `translateY(${high.top - low.top}px)` : "";
		}
		await wait(after);
		assert.equal(document.elementFromPoint(spot.x, spot.y)?.closest("button"), notNow);
		await from.press();
	};
	return { ...from, pressAt };
}

it("holds Not now back for longer than Approve only in the first 2 s of a card that moves all the time", async () => {
	const { page: at, pressAt, request } = await onMoving();
	await pressAt(0, 550);
	await wait(100);
	assert.equal(await endOf(request), "open", "after the first move");
	await pressAt(4, 550);
	await waitFor(async () => assert.equal(await endOf(request), "Not now"), SOON);
	assert.equal(approves(at), 0);
});

it("closes nothing by a tap for Approve just after a move, also in a card that has moved for more than 2 s", async () => {
	const { page: at, pressAt, request } = await onMoving();
	await pressAt(4, 200);
	await settled();
	assert.deepEqual([approves(at), await endOf(request)], [0, "open"]);
});

it("takes a press 1 s after the card shows, also when another request closed meanwhile", async () => {
	const { page: at, session, request: other } = await opened();
	const input = { kind: SwarmKind.name, workspace: session, name: "Docs", input: PLAN, by: BY };
	const { request, ...where } = await raised(session, (await at.things.make(input)) as SwarmId, 1);
	at.render(<RequestCard at={{ session: sessionOf(session)!, ...where }} key={request} request={request} />);
	await at.screen.findByRole("button", { name: "Not now" }, SOON);
	const shown = performance.now();
	await wait(500);
	await at.host.root(async (ctx) => {
		const held = await ctx.get(Request, { request: other as RequestId });
		await withTicks(held, "respond")!.answer({ answer: { text: "Not now" } }, ctx);
	}, BACKGROUND_CONTEXT);
	await wait(shown + 1000 - performance.now());
	await at.user.click(await at.screen.findByRole("button", { name: "Not now" }));
	await wait(700);
	assert.deepEqual([await endOf(other), await endOf(request)], ["Not now", "Not now"]);
});
