// The board in a session on a real server: approve, edit and stop, its bees, its tabs, and what each shows.
// roam-test: plugins node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider
import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { beeOf, coordinatorBee } from "../bee.tsx";
import { BOARD_READ, Board } from "../board.tsx";
import { type Plan, type SwarmId, SwarmKind } from "../contract.ts";
import { linesOf } from "../graph.tsx";
import { type Act, act, talkedIn } from "./board.node.ts";

const PLAN: Plan = {
	goal: "Ship the importer",
	members: [
		{ name: "ann", brief: "Write the parser", worktree: true },
		{ name: "bob", brief: "Write the docs" },
		{ name: "vera", brief: "Check both", verifier: true },
	],
};
const APPROVE: Act = ["approve", { revision: 3 }];
const by = "vera";
const BY = { kind: "plugin", plugin: ids.plugin("beowulf.swarm") } as const;

/** The board of a swarm at revision 3 of `plan`, after `acts`; `now` does more to it. Subagent `working` works until it is stopped. */
async function opened(
	acts: readonly Act[] = [],
	as: "participant" | "viewer" = "participant",
	plan = PLAN,
	working?: string,
) {
	const page = await componentPage({
		as,
		builtIns: ["things", "transcript", "mentions", "preferences", "subagents", "sessions"],
	});
	const session = await talkedIn(page.team, working);
	const thing = (await page.things.make({
		kind: SwarmKind.name,
		workspace: session,
		name: "Importer",
		input: plan,
		by: BY,
	})) as SwarmId;
	const now = (...more: Act[]) => act(session, thing, more);
	await now(["plan", plan], ["plan", plan], ...acts);
	function Shown() {
		const held = useThing(SwarmKind, session, thing, BOARD_READ);
		if (held.kind !== "ready") return null;
		return (
			<>
				<Board {...({ held: held.held, thing, workspace: session } as Parameters<typeof Board>[0])} />
				<output data-revision={held.held.data.swarm.revision} />
			</>
		);
	}
	page.render(<Shown />);
	await page.loaded();
	await settled();
	/** The board goes and comes anew, as with an update of the plugin. */
	const again = async () => {
		page.render(null);
		await waitFor(() => assert.equal(document.querySelector("[data-revision]"), null));
		page.render(<Shown />);
		await waitFor(() => assert.ok(document.querySelector("[data-revision]") !== null));
		await settled();
	};
	return { page, now, again };
}
/** Longer than the buttons take no press after what they offer changed. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 900));
const calls = (from: ComponentPage, method: string) =>
	from.calls.log.filter((call) => call.method === method).map((call) => call.args);

it("shows a draft plan, and approves the revision shown", async () => {
	const { page: at } = await opened();
	await at.screen.findByText("Ship the importer");
	assert.ok(at.screen.getByText("Write the parser"));
	await at.user.click(at.screen.getByRole("button", { name: "Approve and start" }));
	await waitFor(() => assert.equal(calls(at, "approve").length, 1));
	assert.deepEqual(calls(at, "approve"), [[{ revision: 3 }]]);
	await at.screen.findByRole("button", { name: "Stop members" });
	// The button shows once the plan is approved, and takes a press a moment later, once the coordinator was told too.
	await at.loaded();
	await settled();
	await at.user.click(at.screen.getByRole("button", { name: "Stop members" }));
	await waitFor(() => assert.equal(calls(at, "stop").length, 1));
	assert.deepEqual(calls(at, "stop"), [[{ conversations: [] }]]);
	await at.screen.findByRole("button", { name: "Approve and start" });
});

it("edits the plan: a brief, a worktree, a member less", async () => {
	const { page: at } = await opened();
	await at.user.click(await at.screen.findByRole("button", { name: "Edit plan" }));
	const brief = at.screen.getByLabelText("Brief of ann");
	await at.user.clear(brief);
	await at.user.type(brief, "Write it well");
	await at.user.click(at.screen.getAllByRole("checkbox")[0]!);
	await settled();
	await at.user.click(at.screen.getByRole("button", { name: "Remove bob" }));
	await settled();
	await at.user.click(at.screen.getByRole("button", { name: "Save plan" }));
	await waitFor(() => assert.equal(calls(at, "edit").length, 1));
	const members = [
		{ name: "ann", brief: "Write it well" },
		{ name: "vera", brief: "Check both", verifier: true },
	];
	assert.deepEqual(calls(at, "edit"), [[{ revision: 3, plan: { goal: "Ship the importer", members } }]]);
	assert.ok(await at.screen.findByRole("button", { name: "Edit plan" }));
});

it("shows a member's level, and keeps it when a person edits the plan", async () => {
	const levelled: Plan = { ...PLAN, members: [{ name: "ann", brief: "Write", level: "hard" }, PLAN.members[2]!] };
	const { page: at } = await opened([], "participant", levelled);
	await at.screen.findByText(/hard level/);
	await at.user.click(at.screen.getByRole("button", { name: "Edit plan" }));
	await at.user.click(await at.screen.findByRole("button", { name: "Save plan" }));
	await waitFor(() => assert.equal(calls(at, "edit").length, 1));
	assert.deepEqual(calls(at, "edit"), [[{ revision: 3, plan: levelled }]]);
});

it("keeps what a person typed when the plan changes meanwhile, and saves for the revision they read", async () => {
	const { page: at, now } = await opened();
	await at.user.click(await at.screen.findByRole("button", { name: "Edit plan" }));
	const goal = () => at.screen.getByLabelText<HTMLTextAreaElement>("Goal");
	await at.user.type(goal(), " today");
	await now(["plan", { ...PLAN, goal: "Another" }]);
	await waitFor(() => assert.ok(document.querySelector("[data-revision='4']") !== null));
	assert.equal(goal().value, "Ship the importer today");
	await at.user.click(at.screen.getByRole("button", { name: "Save plan" }));
	await waitFor(() => assert.equal(calls(at, "edit").length, 1));
	assert.deepEqual(
		calls(at, "edit").map(([args]) => (args as { revision: number }).revision),
		[3],
	);
	await at.screen.findByText("The plan changed since you opened it. Read it again.");
	assert.equal(goal().value, "Ship the importer today");
});

it("keeps what was changed in the plan's form when the board is drawn anew, until it is saved or cancelled", async () => {
	const { page: at, now, again } = await opened();
	const goal = () => at.screen.getByLabelText<HTMLTextAreaElement>("Goal");
	const edit = async () => at.user.click(await at.screen.findByRole("button", { name: "Edit plan" }));
	await edit();
	await again();
	await edit();
	await at.user.type(goal(), " today");
	await settled();
	await at.user.click(at.screen.getByRole("button", { name: "Remove bob" }));
	await now(["plan", { ...PLAN, goal: "Another" }]);
	await again();
	assert.equal(goal().value, "Ship the importer today");
	assert.equal(at.screen.queryByLabelText("Brief of bob"), null);
	await at.user.click(at.screen.getByRole("button", { name: "Save plan" }));
	await at.screen.findByText("The plan changed since you opened it. Read it again.");
	assert.equal((calls(at, "edit")[0]![0] as { revision: number }).revision, 3);
	await at.user.click(at.screen.getByRole("button", { name: "Cancel" }));
	await again();
	await edit();
	assert.equal(goal().value, "Another");
	await settled();
	await at.user.type(goal(), " one");
	await at.user.click(at.screen.getByRole("button", { name: "Save plan" }));
	await at.screen.findByRole("button", { name: "Edit plan" });
	await again();
	assert.ok(at.screen.getByRole("button", { name: "Edit plan" }));
});

it("shows the board's tasks, posts and merged result, without buttons to a reader", async () => {
	const failed = { sha: "abcdef1234", pass: false, by, at: 1, command: "npm test", exitCode: 1, output: "2 failed" };
	const merged = { ...failed, sha: "fedcba9876", pass: true };
	const items = [
		{ id: "parser", title: "Parse", owner: "ann", status: "in_progress" },
		{ id: "docs", title: "Document", owner: "bob", after: ["parser"] },
	];
	const { page: at } = await opened(
		[
			APPROVE,
			["setTasks", { items, by: "coordinator" }],
			["integrated", { branch: "swarm/x/integration", sha: merged.sha }],
			["judge", { task: "parser", verdict: failed, since: 1 }],
			["judge", { verdict: merged, since: 1, head: merged.sha }],
			["note", { by: "ann", text: "@bob @vera The format has no header" }],
			["note", { by, text: "@ann Failed" }],
		],
		"viewer",
	);
	await at.screen.findByText("Failed at abcdef1 (vera)");
	assert.match(at.screen.getByText(/npm test/, { selector: "pre" }).textContent!, /exit 1\)\n2 failed/);
	assert.ok(at.screen.getByText("open · bob · after parser"));
	assert.ok(at.screen.getByText("Passed at fedcba9 (vera)"));
	const posts = [...document.querySelectorAll("[data-swarm-post]")].map((post) => post.textContent);
	assert.equal(posts.length, 5);
	assert.match(posts[0]!, /@vera → @ann#5/);
	assert.match(posts[1]!, /not started@ann → @bob @vera#4 · .*The format has no header/);
	await at.loaded();
	assert.equal(at.screen.queryAllByRole("button").length, 0);
});

it("shows the tasks that are not done, blocked first, and folds the done ones", async () => {
	const statuses = ["done", "open", "in_progress", "done", "blocked", "open"] as const;
	const items = statuses.map((status, n) => ({ id: `t${n}`, title: "Do it", owner: "ann", status }));
	const { page: at, now } = await opened([APPROVE, ["setTasks", { items, by: "coordinator" }]]);
	const visible = () =>
		[...document.querySelectorAll<HTMLElement>("[data-swarm-task]")]
			.filter((task) => task.checkVisibility())
			.map((task) => task.dataset.swarmTask);
	const fold = await at.screen.findByText("2 done");
	assert.deepEqual(visible(), ["t4", "t2", "t1", "t5"]);
	await at.user.click(fold);
	assert.deepEqual(visible(), ["t4", "t2", "t1", "t5", "t0", "t3"]);
	await now(["setTasks", { items: items.map((item) => ({ ...item, status: "open" })), by: "coordinator" }]);
	await waitFor(() => assert.equal(at.screen.queryByText(/^\d+ done$/), null));
	assert.equal(visible().length, 6);
});

it("keeps the keyboard's place: into the form, back to its button, and never onto Stop members", async () => {
	const { page: at } = await opened();
	const focused = () => document.activeElement?.textContent;
	const edit = () => at.screen.findByRole("button", { name: "Edit plan" });
	await at.loaded();
	for (const leave of ["Cancel", "Save plan"]) {
		await settled();
		(await edit()).focus();
		await at.user.keyboard("{Enter}");
		assert.equal(document.activeElement, await at.screen.findByLabelText("Goal"));
		at.screen.getByRole("button", { name: leave }).focus();
		await at.user.keyboard("{Enter}");
		await edit();
		await waitFor(() => assert.equal(focused(), "Edit plan"));
	}
	await at.loaded();
	await settled();
	at.screen.getByRole("button", { name: "Approve and start" }).focus();
	await at.user.keyboard("{Enter}");
	await at.screen.findByRole("button", { name: "Stop members" });
	assert.equal(focused(), "Nobody is working");
	await at.user.keyboard("{Enter}");
	await at.loaded();
	assert.equal(calls(at, "stop").length, 0);
	await settled();
	at.screen.getByRole("button", { name: "Stop members" }).focus();
	await at.user.keyboard("{Enter}");
	await at.screen.findByRole("button", { name: "Approve and start" });
	assert.equal(focused(), "Waiting for your approval");
	await at.user.keyboard("{Enter}");
	await at.loaded();
	assert.equal(calls(at, "approve").length, 1);
});

const GAPS = [0, 60, 120, 250, 350, 500, 700];
const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const button = (at: ComponentPage, name: string) => at.screen.findByRole("button", { name });

/** Presses the mouse twice where button `name` is, `gap` apart, whatever is there by then. */
async function twice(at: ComponentPage, name: string, gap: number) {
	await at.user.mouse.move(await button(at, name));
	for (const wait of [gap, 0]) {
		await at.user.mouse.down();
		await at.user.mouse.up();
		await after(wait);
	}
}
const spot = (one: HTMLElement) => {
	const { x, y, width, height } = one.getBoundingClientRect();
	return { x, y, width, height };
};

for (const phone of [false, true])
	it(`does one thing on a double press, however far apart, ${phone ? "on a phone" : "on a desktop"}`, async () => {
		const { page: at } = await opened();
		if (phone) await at.setViewport({ width: 390, height: 844, phone });
		for (const [round, gap] of GAPS.entries()) {
			await twice(at, "Approve and start", gap);
			await button(at, "Stop members");
			await settled();
			assert.deepEqual(
				[calls(at, "approve").length, calls(at, "stop").length],
				[round + 1, round],
				`approve ${gap}`,
			);
			await at.loaded();
			await twice(at, "Stop members", gap);
			await button(at, "Approve and start");
			await settled();
			assert.deepEqual(
				[calls(at, "approve").length, calls(at, "stop").length],
				[round + 1, round + 1],
				`stop ${gap}`,
			);
			await at.loaded();
		}
	});

for (const phone of [false, true])
	it(`keeps both buttons where they are while a member works, ${phone ? "on a phone" : "on a desktop"}`, async () => {
		const { page: at, now } = await opened([APPROVE], "participant", PLAN, "ann");
		if (phone) await at.setViewport({ width: 390, height: 844, phone });
		const members = PLAN.members.map((one) => ({ ...one, started: true }));
		await now(["started", { revision: 3, base: "abcdef1234", members }]);
		for (const [round, gap] of GAPS.entries()) {
			await now(["plan", { ...PLAN, goal: `Goal ${round}` }]);
			await button(at, "Approve and start");
			await settled();
			const stop = spot(await button(at, "Stop members"));
			await twice(at, "Approve and start", gap);
			await waitFor(() => assert.equal(at.screen.queryByText("Waiting for your approval"), null));
			assert.ok(at.screen.getByText("1 of 3 working"));
			assert.deepEqual(spot(await button(at, "Stop members")), stop);
			await settled();
			assert.deepEqual([calls(at, "approve").length, calls(at, "stop").length], [round + 1, 0], `${gap}`);
			await at.loaded();
		}
		await now(["plan", { ...PLAN, goal: "Last" }]);
		const approve = spot(await button(at, "Approve and start"));
		await settled();
		await twice(at, "Stop members", 350);
		await at.screen.findByText("Nobody is working");
		assert.deepEqual(spot(await button(at, "Approve and start")), approve);
		await settled();
		assert.deepEqual([calls(at, "approve").length, calls(at, "stop").length], [GAPS.length, 1]);
	});

it("takes no press for a moment after the buttons changed, counted from the change, then takes one", async () => {
	const { page: at } = await opened();
	const sent = () => [calls(at, "approve").length, calls(at, "stop").length];
	const slow = at.calls.hold(SwarmKind.contract, "approve");
	(await button(at, "Approve and start")).click();
	await after(1000);
	slow.release();
	const stop = await button(at, "Stop members");
	const changed = performance.now();
	await at.loaded();
	stop.focus();
	for (const gap of GAPS.slice(0, -1)) {
		await after(gap - (performance.now() - changed));
		stop.click();
		await at.user.keyboard("{Enter}");
		assert.equal(document.activeElement, stop);
		assert.equal(stop.getAttribute("aria-disabled"), null);
	}
	assert.deepEqual(sent(), [1, 0]);
	await after(850 - (performance.now() - changed));
	stop.click();
	await button(at, "Approve and start");
	assert.deepEqual(sent(), [1, 1]);
});

for (const phone of [false, true])
	it(`stops the members while the agent keeps changing the plan, ${phone ? "on a phone" : "on a desktop"}`, async () => {
		const { page: at, now } = await opened([APPROVE], "participant", PLAN, "ann");
		if (phone) await at.setViewport({ width: 390, height: 844, phone });
		const members = PLAN.members.map((one) => ({ ...one, started: true }));
		await now(["started", { revision: 3, base: "abcdef1234", members }], ["plan", PLAN]);
		await button(at, "Approve and start");
		const stop = await button(at, "Stop members");
		const shown = () => Number(document.querySelector<HTMLElement>("[data-revision]")!.dataset.revision);
		for (let change = 0; change < 6; change++) {
			const before = shown();
			await now(["plan", { ...PLAN, goal: `Goal ${change}` }]);
			await waitFor(() => assert.ok(shown() > before));
			await after(200);
		}
		const before = shown();
		await now(["plan", { ...PLAN, goal: "Last" }]);
		await waitFor(() => assert.ok(shown() > before));
		await at.user.mouse.move(stop);
		await at.user.mouse.down();
		await at.user.mouse.up();
		await waitFor(() => assert.equal(calls(at, "stop").length, 1));
		await at.loaded();
	});

it("changes nothing else in the plan's form by a double press on the last Remove", async () => {
	const { page: at } = await opened();
	await at.setViewport({ width: 1280, height: 500, phone: false });
	const ticks = () => at.screen.getAllByRole("checkbox").map((one: HTMLElement) => one.getAttribute("aria-checked"));
	for (const gap of GAPS) {
		await settled();
		await at.user.click(await button(at, "Edit plan"));
		await settled();
		// Scrolled so that what is left slides down by the height of the member removed.
		(await button(at, "Cancel")).scrollIntoView({ block: "end" });
		await twice(at, "Remove vera", gap);
		assert.equal(at.screen.queryByLabelText("Brief of vera"), null, `${gap} ms`);
		await settled();
		assert.deepEqual(ticks(), ["true", "false"], `${gap} ms`);
		at.screen.getAllByRole("checkbox")[1]!.click();
		await waitFor(() => assert.deepEqual(ticks(), ["true", "true"]));
		await at.user.click(await button(at, "Cancel"));
	}
});

it("takes no press on a checkbox, Save plan or Cancel for a moment after a removal", async () => {
	const { page: at } = await opened();
	await at.user.click(await button(at, "Edit plan"));
	await settled();
	(await button(at, "Remove bob")).click();
	await waitFor(() => assert.equal(at.screen.queryByLabelText("Brief of bob"), null));
	const [ann] = at.screen.getAllByRole("checkbox");
	ann!.click();
	(await button(at, "Save plan")).click();
	(await button(at, "Cancel")).click();
	await after(100);
	assert.equal(ann!.getAttribute("aria-checked"), "true");
	assert.equal(calls(at, "edit").length, 0);
	assert.ok(at.screen.getByLabelText("Brief of ann"));
	await settled();
	await at.user.click(await button(at, "Save plan"));
	await waitFor(() => assert.equal(calls(at, "edit").length, 1));
	await button(at, "Edit plan");
});

for (const gap of GAPS)
	it(`removes one member on a double press, ${gap} ms apart, and keeps the keyboard's place`, async () => {
		const { page: at } = await opened();
		await at.user.click(await button(at, "Edit plan"));
		await settled();
		await twice(at, "Remove ann", gap);
		assert.equal(at.screen.queryByLabelText("Brief of ann"), null);
		assert.ok(at.screen.getByLabelText("Brief of bob"));
		assert.equal(document.activeElement?.textContent, "Remove bob");
		await settled();
		await at.user.keyboard("{Enter}");
		assert.equal(at.screen.queryByLabelText("Brief of bob"), null);
		assert.equal(document.activeElement?.textContent, "Remove vera");
	});

it("does not open the plan's form again by a second Enter on Cancel or Save plan", async () => {
	const { page: at } = await opened();
	for (const leave of ["Cancel", "Save plan"]) {
		await settled();
		await at.user.click(await button(at, "Edit plan"));
		(await button(at, leave)).focus();
		await at.user.keyboard("{Enter}");
		await button(at, "Edit plan");
		await after(120);
		await at.user.keyboard("{Enter}");
		await settled();
		assert.equal(at.screen.queryByLabelText("Goal"), null);
	}
});

it("keeps what the keyboard is on clear of the fixed head", async () => {
	const text = "a long line ".repeat(120).trim();
	const posts = Array.from({ length: 12 }, (): Act => ["note", { by: "ann", text }]);
	const { page: at } = await opened([APPROVE, ...posts], "participant", { ...PLAN, goal: text });
	for (const width of [1280, 390, 320]) {
		await at.setViewport({ width, height: 844, phone: width < 1280 });
		await after(100);
		const folds = [...document.querySelectorAll<HTMLElement>("[data-swarm-post] button[aria-expanded]")];
		const head = document.querySelector("[data-swarm-board] > div")!;
		folds.at(-1)!.focus();
		for (const fold of folds.toReversed()) {
			fold.focus();
			const [top, under] = [fold.getBoundingClientRect().top, head.getBoundingClientRect().bottom];
			assert.ok(top >= under, `${width}: ${top} under ${under}`);
		}
	}
});

it("gives the plan's fields the page's width, and says above Save why it was refused", async () => {
	const { page: at, now } = await opened();
	await at.user.click(await at.screen.findByRole("button", { name: "Edit plan" }));
	const form = document.querySelector("[data-swarm-plan]")!.getBoundingClientRect();
	for (const label of ["Goal", "Brief of ann"]) {
		const field = at.screen.getByLabelText(label).getBoundingClientRect();
		assert.ok(
			field.width > form.width * 0.9 && field.right <= form.right,
			`${label}: ${field.width} of ${form.width}`,
		);
	}
	await now(["plan", { ...PLAN, goal: "Another" }]);
	const save = at.screen.getByRole("button", { name: "Save plan" });
	await at.user.click(save);
	const refused = (await at.screen.findByRole("alert")).getBoundingClientRect();
	assert.ok(refused.height > 0 && refused.bottom <= save.getBoundingClientRect().top);
});

it("offers to stop a member that still works beside a changed plan's approval", async () => {
	const { page: at, now } = await opened([APPROVE], "participant", PLAN, "ann");
	const buttons = () =>
		at.screen
			.getAllByRole("button", { name: /Approve and start|Stop members/ })
			.map((one: HTMLElement) => one.textContent);
	await at.screen.findByText("Nobody is working");
	await now([
		"started",
		{ revision: 3, base: "abcdef1234", members: PLAN.members.map((one) => ({ ...one, started: true })) },
	]);
	await now(["plan", { ...PLAN, goal: "Another" }]);
	await at.screen.findByText("Waiting for your approval");
	assert.ok(at.screen.getByText("1 of 3 working"));
	assert.deepEqual(buttons(), ["Stop members", "Approve and start"]);
	await at.loaded();
	await settled();
	await at.user.click(at.screen.getByRole("button", { name: "Stop members" }));
	await at.screen.findByText("Nobody is working");
	assert.deepEqual(buttons(), ["Approve and start"]);
	assert.equal(document.activeElement?.textContent, "Waiting for your approval");
});

it("gives a finger 44 pixels, and a mouse the usual size", async () => {
	const text = "a long line ".repeat(40).trim();
	const items = [{ id: "parser", title: "Parse", owner: "ann", status: "done" }];
	const { page: at } = await opened([
		["setTasks", { items, by: "coordinator" }],
		["note", { by: "ann", text }],
	]);
	const heights = () =>
		[...document.querySelectorAll("[data-swarm-board] :is(button, summary)")]
			.filter((one) => one.checkVisibility())
			.map((one) => Math.round(one.getBoundingClientRect().height));
	for (const tab of ["Members", "Board"]) {
		await at.user.click(await at.screen.findByRole("tab", { name: tab }));
		await at.setViewport({ width: 1280, height: 900, phone: false });
		assert.ok(
			heights().every((height) => height < 44),
			heights().join(),
		);
		await at.setViewport({ width: 390, height: 844, phone: true });
		assert.ok(
			heights().every((height) => height >= 44),
			heights().join(),
		);
	}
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
	const { page: at } = await opened();
	await at.screen.findByText("Ship the importer");
	assert.equal(at.screen.getAllByText("needs approval").length, 4);
	const bees = [...document.querySelectorAll("[data-bee]")];
	assert.ok(bees.every((bee) => bee.getAttribute("aria-hidden") === "true"));
	assert.deepEqual(new Set(bees.map((bee) => bee.getAttribute("data-bee"))), new Set(["approval"]));
});

it("opens a draft on Members and a running swarm on Board, until a person picks a tab", async () => {
	const { page: at, now } = await opened();
	const shown = () => at.screen.getByRole("tab", { selected: true }).textContent;
	await at.screen.findByText("Ship the importer");
	assert.equal(shown(), "Members");
	await now(APPROVE);
	await waitFor(() => assert.equal(shown(), "Board"));
	await settled();
	await at.user.click(at.screen.getByRole("tab", { name: "Graph" }));
	assert.equal(shown(), "Graph");
	await now(["stop", { conversations: [] }]);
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
	const posts = notes.map(
		({ by, to }): Act => ["note", { by, text: [...to.map((name) => `@${name}`), "x"].join(" ") }],
	);
	const { page: at } = await opened([APPROVE, ...posts]);
	await at.user.click(await at.screen.findByRole("tab", { name: "Graph" }));
	assert.ok(at.screen.getByText("@ann → @bob: 2 posts"));
	assert.ok(at.screen.getByText("@bob → @ann: 1 post"));
	const widths = [...document.querySelectorAll("path[marker-end]")].map((line) => line.getAttribute("stroke-width"));
	assert.deepEqual(widths, ["3", "1.5", "1.5"]);
});

it("points a line at whom it is for, however close the bees are", async () => {
	const names = Array.from({ length: 16 }, (_, index) => `m${index}`);
	const members = names.map((name, n) => ({ name, brief: "x", ...(n === 0 ? { verifier: true } : {}) }));
	const posts = names.map((name, n): Act => ["note", { by: name, text: `@${names[n + 1] ?? "coordinator"} x` }]);
	const { page: at } = await opened(posts, "participant", { ...PLAN, members });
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

it("has a low head: two lines of the goal, then the state and both buttons in one row", async () => {
	const goal =
		"Run the page tests of six plugins on the new version, say what fails and why, and mend each fault with a test that failed before";
	const { page: at } = await opened([APPROVE], "participant", { ...PLAN, goal });
	const box = (one: Element) => one.getBoundingClientRect();
	const head = document.querySelector("[data-swarm-board] > div")!;
	const state = document.querySelector("[data-swarm-state]")!;
	const board = document.querySelector<HTMLElement>("[data-swarm-board]")!;
	const [stop, edit] = [await button(at, "Stop members"), await button(at, "Edit plan")];
	board.style.boxSizing = "border-box";
	const words = state.firstChild as globalThis.Text;
	assert.equal(words.data, "Nobody is working");
	// 358: what Pi's side pane leaves the board in a window 1280 wide. 348: the narrowest with one row.
	for (const width of [320, 348, 358, 400, 800]) {
		board.style.width = `${width}px`;
		await after(100);
		assert.equal(box(stop).top, box(edit).top, `${width}`);
		assert.ok(box(edit).right <= box(board).right, `${width}`);
		for (const text of ["10 of 16 working", "Nobody is working"]) {
			words.data = text;
			assert.ok(state.scrollWidth <= state.clientWidth, `${width}: "${text}" is cut`);
		}
		assert.equal(box(state).bottom > box(stop).top, width > 320, `${width}: one row`);
		assert.ok(box(head).height <= (width === 320 ? 180 : 140), `${width}: ${box(head).height}`);
		assert.equal(at.screen.queryByRole("button", { name: "Show all" }) !== null, width < 800, `${width}: Show all`);
	}
});

it("marks only the chosen tab, also with the mouse on another", async () => {
	const { page: at } = await opened([APPROVE]);
	const tab = (name: string) => at.screen.getByRole("tab", { name });
	await at.user.click(tab("Members"));
	await at.user.mouse.move(tab("Graph"));
	assert.ok(tab("Graph").matches(":hover"));
	assert.equal(getComputedStyle(tab("Graph"), "::after").content, "none");
	const line = document.querySelector('[role="tablist"] > :not([role="tab"])')!;
	await waitFor(() => assert.equal(line.getBoundingClientRect().left, tab("Members").getBoundingClientRect().left));
	assert.ok(line.getBoundingClientRect().height >= 2);
});

for (const width of [320, 800])
	it(`picks no tab by a double press on Approve, ${width} wide`, async () => {
		const { page: at } = await opened();
		document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = `${width}px`;
		await twice(at, "Approve and start", 350);
		await button(at, "Stop members");
		await settled();
		assert.equal(at.screen.getByRole("tab", { name: "Board" }).getAttribute("aria-selected"), "true");
		await at.user.click(at.screen.getByRole("tab", { name: "Members" }));
		assert.equal(at.screen.getByRole("tab", { name: "Members" }).getAttribute("aria-selected"), "true");
	});

it("folds a long post", async () => {
	const text = "a long line ".repeat(120).trim();
	const { page: at } = await opened([APPROVE, ["note", { by: "ann", text }]]);
	const button = await at.screen.findByRole("button", { name: "Show all" });
	await at.user.click(button);
	assert.equal(at.screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded"), "true");
});

for (const width of [380, 800])
	for (const gap of [100, 250, 400])
		it(`only folds the goal by a double press on Show less, ${width} wide, ${gap} ms apart`, async () => {
			// So long that Approve comes where Show less was.
			const goal = Array.from({ length: 5 }, (_, n) => `line ${n} of the goal`).join("\n");
			const { page: at } = await opened([], "participant", { ...PLAN, goal });
			document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = `${width}px`;
			await at.user.click(await button(at, "Show all"));
			await settled();
			const { x, y, width: wide, height } = spot(await button(at, "Show less"));
			await twice(at, "Show less", gap);
			const under = document.elementFromPoint(x + wide / 2, y + height / 2);
			assert.equal(under?.closest("button")?.textContent, "Approve and start");
			await settled();
			assert.equal(calls(at, "approve").length, 0);
			await at.user.click(await button(at, "Approve and start"));
			await waitFor(() => assert.equal(calls(at, "approve").length, 1));
		});
