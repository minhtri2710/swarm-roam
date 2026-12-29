// The board's tab of changes on a real server: what waits for a person, what a decision names, and stray presses.
// roam-test: plugins node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider
import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { BOARD_READ, Board } from "../board.tsx";
import { type Plan, type Stage, type SwarmId, SwarmKind } from "../contract.ts";
import { type Act, act, talkedIn } from "./board.node.ts";

const PLAN: Plan = {
	goal: "Ship the importer",
	members: [
		{ name: "ann", brief: "Write the parser" },
		{ name: "vera", brief: "Check it", verifier: true },
	],
};
const BY = { kind: "plugin", plugin: ids.plugin("beowulf.swarm") } as const;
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
const caller = { name: "ann", conversation: "2" };
const sha = (letter: string) => letter.repeat(40);
const ADDRESS = "https://example.com/importer";
const SETTINGS = { id: "s", keys: [{ key: "http.proxy", id: "p" }], odd: ["http.proxy"] };
const TARGET = {
	...{ folder: "/work/importer", pushes: [{ address: ADDRESS, id: "o" }], settings: SETTINGS },
	commands: ["git push origin HEAD:main"],
};
const WHERE = { repo: "/work/importer", pushes: TARGET.pushes, settings: SETTINGS };
const propose = (stages = STAGES): Act => ["propose", { name: "Release", stages, why: "One way", by: "coordinator" }];
const ACCEPTED: Act[] = [
	["approve", { revision: 1 }],
	propose(),
	["decideWorkflow", { name: "Release", version: 1, accept: true }],
];
const open = (title: string, after: number[] = []): Act => [
	"openChange",
	{ title, folder: "/work/importer", after, workflow: "Release" },
];
const submit = (change: number, commit: string): Act => [
	"submit",
	{ change, sha: commit, lines: 12, by: "ann", conversation: "2", contains: [], ...WHERE },
];
const check = (change: number, commit: string, answer: "pass" | "fail" = "pass"): Act => [
	"answer",
	{
		doing: { change, stage: "Self-check", commit, caller },
		answers: [{ item: "narrow", answer, ...(answer === "pass" ? {} : { note: "It is cut" }) }],
	},
];
const waiting = (change: number, letter: string): Act[] => [submit(change, sha(letter)), check(change, sha(letter))];

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Longer than the buttons take no press after they changed or moved. */
const settled = () => after(900);

async function opened(acts: readonly Act[], as: "participant" | "viewer" | "owner" = "participant", language = "en") {
	const page = await componentPage({
		// Pi's own texts have no Vietnamese: those stay English.
		...(language === "en" ? {} : { expectErrors: "texts of Pi without this language" }),
		...{ as, language },
		builtIns: ["things", "transcript", "mentions", "preferences", "subagents", "sessions"],
	});
	const session = await talkedIn(page.team);
	const thing = (await page.things.make({
		...{ kind: SwarmKind.name, workspace: session, name: "Importer" },
		...{ input: PLAN, by: BY },
	})) as SwarmId;
	const now = (...more: Act[]) => act(session, thing, more);
	await now(...acts);
	function Shown() {
		const held = useThing(SwarmKind, session, thing, BOARD_READ);
		if (held.kind !== "ready") return null;
		return <Board {...({ held: held.held, thing, workspace: session } as Parameters<typeof Board>[0])} />;
	}
	page.render(<Shown />);
	await page.loaded();
	await settled();
	return { page, now };
}
/** The tab's name begins so in English and in Vietnamese. */
const tab = (at: ComponentPage) => at.screen.findByRole("tab", { name: /^(Changes|Thay đổi)/ });
const show = async (at: ComponentPage) => {
	await at.user.click(await tab(at));
	await settled();
};
const button = (at: ComponentPage, name: string) => at.screen.findByRole("button", { name });
const calls = (from: ComponentPage, method: string) =>
	from.calls.log.filter((call) => call.method === method).map(({ args }) => args[0] as Record<string, unknown>);
const rows = () =>
	[...document.querySelectorAll<HTMLElement>("[data-swarm-change]")].map((row) => row.dataset.swarmChange);
/** Presses the mouse twice in one place, `gap` apart, whatever is there by then. */
async function twice(at: ComponentPage, name: string, gap: number) {
	await at.user.mouse.move(await button(at, name));
	for (const wait of [gap, 0]) {
		await at.user.mouse.down();
		await at.user.mouse.up();
		await after(wait);
	}
}

it("has no tab of changes before there is one, and keeps the others where they were when it comes", async () => {
	const { page: at, now } = await opened(ACCEPTED);
	const names = () => at.screen.getAllByRole("tab").map((one: HTMLElement) => one.textContent);
	assert.deepEqual(names(), ["Board", "Members", "Graph"]);
	await now(open("Stop button"));
	await tab(at);
	assert.deepEqual(names(), ["Board", "Members", "Graph", "Changes"]);
	await now(...waiting(1, "a"));
	await waitFor(() => assert.deepEqual(names(), ["Board", "Members", "Graph", "Changes 1"]));
});

it("shows what waits for a person first, and approves exactly what it shows", async () => {
	const { page: at, now } = await opened([
		...ACCEPTED,
		...[open("Stop button"), open("Sign-ins kept"), open("Photo picker", [2])],
		...waiting(2, "b"),
	]);
	await show(at);
	assert.deepEqual(rows(), ["2", "1", "3"]);
	const text = () => document.querySelector("[data-swarm-change='2']")!.textContent!;
	for (const part of [
		"Needs you",
		"Push 2/2",
		"bbbbbbb",
		"12 lines",
		ADDRESS,
		"http.proxy",
		"Swarm doesn't check that it arrived.",
		TARGET.folder,
		...TARGET.commands,
	])
		assert.ok(text().includes(part), `${part} in ${text()}`);
	assert.ok(at.screen.getByText("ann says it passed", { exact: false }));
	assert.ok(at.screen.getByText("After: Sign-ins kept"));
	await at.user.click(await button(at, "Approve Push"));
	await waitFor(() => assert.equal(calls(at, "decideStage").length, 1));
	const seen = calls(at, "decideStage")[0]!.seen;
	assert.deepEqual(calls(at, "decideStage"), [
		{ change: 2, stage: "Push", commit: sha("b"), seen, ...TARGET, lost: [], decision: "approved" },
	]);
	await at.screen.findByText(/ready to run/);
	await now(["begin", { run: "r1", doing: { change: 2, stage: "Push", commit: sha("b"), caller }, target: TARGET }]);
	await button(at, "Run Push again");
	assert.ok(at.screen.getByText(/^bbbbbbb may be on the remote already/));
	assert.ok(at.screen.getByText(/^Sign-ins kept, Push,/));
	await settled();
	await at.user.click(await button(at, "Run Push again"));
	await waitFor(() => assert.deepEqual(calls(at, "decideStage").at(-1)!.lost, ["r1"]));
	await at.screen.findByText(/ready to run/);
});

it("sends back the commit that was shown, with a note, and says so when another came meanwhile", async () => {
	const { page: at, now } = await opened([...ACCEPTED, open("Stop button"), ...waiting(1, "a")]);
	await show(at);
	await at.user.click(await button(at, "Send back"));
	await at.user.type(await at.screen.findByLabelText("What should change in aaaaaaa?"), "Too wide");
	await settled();
	await now(...waiting(1, "c"));
	await at.screen.findByText(/ccccccc/);
	await settled();
	await at.user.click(await button(at, "Send back"));
	await at.screen.findByText("This changed since you looked. Read it again.");
	assert.equal(calls(at, "decideStage")[0]!.commit, sha("a"));
	assert.ok(at.screen.getByDisplayValue("Too wide"));
	await settled();
	await at.user.click(await button(at, "Cancel"));
	await settled();
	await at.user.click(await button(at, "Send back"));
	await at.user.type(await at.screen.findByLabelText("What should change in ccccccc?"), "Too wide");
	await settled();
	await at.user.click(await button(at, "Send back"));
	await at.screen.findByText(/sent back, needs a new commit/);
	const last = calls(at, "decideStage").at(-1)!;
	assert.deepEqual([last.commit, last.note, last.decision], [sha("c"), "Too wide", "sentBack"]);
	await waitFor(() => assert.equal(document.activeElement?.tagName, "SUMMARY"));
});

it("asks after two failed commits whether a change goes on, and drops it", async () => {
	const failing = (letter: string) => [submit(1, sha(letter)), check(1, sha(letter), "fail")];
	const { page: at } = await opened([...ACCEPTED, open("Stop button"), ...failing("a"), ...failing("b")]);
	await show(at);
	assert.ok(at.screen.getByText("Two commits failed. Let it go on?"));
	await twice(at, "Let it go on", 350);
	await at.screen.findByText(/failed, needs a new commit/);
	await settled();
	assert.deepEqual([calls(at, "decideStage").length, calls(at, "dropChange").length], [1, 0]);
});

it("shows every line a proposal changes, and lets only who may edit the settings accept it", async () => {
	const changed = [{ ...STAGES[0]!, items: ["narrow", "Reload while a dialog is open"] }, STAGES[1]!];
	const { page: at } = await opened([...ACCEPTED, propose(changed)]);
	await show(at);
	const marked = (tag: string) =>
		[...document.querySelectorAll(`[data-swarm-proposal] > pre ${tag}`)].map((one) => one.textContent);
	assert.deepEqual([marked("ins"), marked("del")], [["+    • Reload while a dialog is open"], []]);
	await at.user.click(await button(at, "Accept"));
	await at.screen.findByText(/needs the right to edit Swarm's settings/);
});

it("gives a reader no buttons, and no count", async () => {
	const { page: at } = await opened([...ACCEPTED, open("Stop button"), ...waiting(1, "a"), propose()], "viewer");
	await show(at);
	assert.equal((await tab(at)).textContent, "Changes");
	const names = [...document.querySelectorAll("[role=tabpanel] button")].map((one) => one.textContent);
	assert.deepEqual(names, []);
	assert.equal(at.screen.queryByText("Needs you"), null);
});

for (const width of [380, 800])
	for (const gap of [0, 120, 350, 700])
		it(`decides one thing by a double press, ${width} wide, ${gap} ms apart`, async () => {
			const { page: at } = await opened([
				...ACCEPTED,
				...[open("Stop button"), ...waiting(1, "a"), open("Sign-ins kept"), ...waiting(2, "b")],
			]);
			document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = `${width}px`;
			await show(at);
			const buttons = await at.screen.findAllByRole("button", { name: "Approve Push" });
			await at.user.mouse.move(buttons[0]!);
			for (const wait of [gap, 0]) {
				await at.user.mouse.down();
				await at.user.mouse.up();
				await after(wait);
			}
			await waitFor(() => assert.equal(at.screen.getAllByRole("button", { name: "Approve Push" }).length, 1));
			await settled();
			assert.deepEqual(
				calls(at, "decideStage").map(({ change }) => change),
				[1],
			);
			await twice(at, "Send back", gap);
			await at.screen.findByRole("textbox");
			await settled();
			assert.equal(calls(at, "decideStage").length, 1);
			// The change that was approved can be approved no more, the other still can.
			await at.user.click(await button(at, "Cancel"));
			await settled();
			await at.user.click(await button(at, "Approve Push"));
			await waitFor(() => assert.equal(calls(at, "decideStage").length, 2));
		});

it("takes no press on a button that another change just moved under the pointer", async () => {
	const { page: at, now } = await opened([
		...ACCEPTED,
		open("Stop button"),
		open("Sign-ins kept"),
		...waiting(2, "b"),
	]);
	await show(at);
	const { top } = (await button(at, "Approve Push")).getBoundingClientRect();
	await now(...waiting(1, "a"));
	await waitFor(() => assert.equal(at.screen.getAllByRole("button", { name: "Approve Push" }).length, 2));
	const moved = at.screen.getAllByRole("button", { name: "Approve Push" });
	assert.ok(moved.some((one: HTMLElement) => Math.round(one.getBoundingClientRect().top) !== Math.round(top)));
	for (const one of moved) {
		await at.user.mouse.move(one);
		await at.user.mouse.down();
		await at.user.mouse.up();
	}
	await after(200);
	assert.equal(calls(at, "decideStage").length, 0);
	await settled();
	await at.user.click(moved[1]!);
	await waitFor(() => assert.equal(calls(at, "decideStage").length, 1));
});

it("speaks Vietnamese, and gives a finger 44 pixels at 380 without scrolling sideways", async () => {
	const { page: at } = await opened(
		[...ACCEPTED, open("Stop button"), ...waiting(1, "a"), propose()],
		"participant",
		"vi",
	);
	await show(at);
	await at.setViewport({ width: 380, height: 844, phone: true });
	await button(at, "Duyệt Push");
	await button(at, "Chấp nhận");
	const small = [...document.querySelectorAll("[data-swarm-board] :is(button, summary)")]
		.filter((one) => one.checkVisibility() && one.getBoundingClientRect().height < 43.5)
		.map((one) => one.textContent);
	assert.deepEqual(small, []);
	const board = document.querySelector("[data-swarm-board]")!;
	assert.ok(board.scrollWidth <= board.clientWidth, `${board.scrollWidth} in ${board.clientWidth}`);
});

/** At 380 pixels, a press held `ms` on the first button `name`, as a finger's is: a pressed button changes its size. */
async function hold(at: ComponentPage, name: string, ms: number) {
	const [one] = await at.screen.findAllByRole("button", { name });
	one!.scrollIntoView({ block: "center" });
	await at.user.mouse.move(one!);
	await at.user.mouse.down();
	await after(ms);
	await at.user.mouse.up();
}
for (const ms of [50, 100, 200])
	it(`takes the first press on each resting button when it is held ${ms} ms`, async () => {
		const failing = (letter: string) => [submit(2, sha(letter)), check(2, sha(letter), "fail")];
		const { page: at } = await opened(
			[
				...ACCEPTED,
				...[open("Stop button"), ...waiting(1, "a"), open("Sign-ins kept"), ...failing("b"), ...failing("c")],
				propose([{ ...STAGES[0]!, items: ["other"] }, STAGES[1]!]),
			],
			"owner",
		);
		document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = "380px";
		await show(at);
		await hold(at, "Send back", ms);
		await at.screen.findByRole("textbox");
		await settled();
		await hold(at, "Cancel", ms);
		await waitFor(() => assert.equal(at.screen.queryByRole("textbox") === null, true));
		await settled();
		await hold(at, "Approve Push", ms);
		await waitFor(() => assert.equal(calls(at, "decideStage").length, 1));
		await settled();
		await hold(at, "Let it go on", ms);
		await waitFor(() => assert.equal(calls(at, "decideStage").length, 2));
		await settled();
		await hold(at, "Accept", ms);
		await waitFor(() => assert.equal(calls(at, "decideWorkflow").length, 1));
	});

it("names every lost run before a decision, and takes no press meant for fewer", async () => {
	const { page: at, now } = await opened([
		...ACCEPTED,
		...[open("Stop button"), ...waiting(1, "a"), open("Same again"), ...waiting(2, "a")],
	]);
	await show(at);
	const begin = (change: number): Act => [
		"begin",
		{ run: `r${change}`, doing: { change, stage: "Push", commit: sha("a"), caller }, target: TARGET },
	];
	const seen = () => {
		const text = document.querySelector("[data-swarm-change='2']")!.textContent!;
		return ["Stop button, Push", "Same again, Push"].filter((one) => text.includes(one));
	};
	assert.deepEqual(seen(), []);
	await at.user.click((await at.screen.findAllByRole("button", { name: "Approve Push" }))[0]!);
	await waitFor(() => assert.equal(calls(at, "decideStage").length, 1));
	await now(begin(1));
	await waitFor(() => assert.deepEqual(seen(), ["Stop button, Push"]));
	// The list just changed: a press now was aimed at what stood there before.
	const second = () => document.querySelector<HTMLElement>("[data-swarm-change='2'] button")!;
	second().scrollIntoView({ block: "center" });
	await at.user.mouse.move(second());
	await at.user.mouse.down();
	await at.user.mouse.up();
	await after(200);
	assert.equal(calls(at, "decideStage").length, 1);
	await settled();
	await at.user.click(second());
	await waitFor(() => assert.deepEqual(calls(at, "decideStage").at(-1)!.lost, ["r1"]));
	await now(begin(2));
	await waitFor(() => assert.deepEqual(seen(), ["Same again, Push"]));
});

it("lets a push pass without another run only once every address has the commit", async () => {
	const stages = [STAGES[0]!, { ...STAGES[1]!, branch: "main" }];
	const target = { ...TARGET, branch: "main" };
	const { page: at, now } = await opened([
		["approve", { revision: 1 }],
		propose(stages),
		["decideWorkflow", { name: "Release", version: 1, accept: true }],
		...[open("Stop button"), ...waiting(1, "a")],
	]);
	await show(at);
	await at.user.click(await button(at, "Approve Push"));
	await at.screen.findByText(/ready to run/);
	const doing = { change: 1, stage: "Push", commit: sha("a"), caller };
	const looked = (state: string): Act => ["looked", { doing, arrived: [state] }];
	await now(["begin", { run: "r1", doing, target }], looked("missing"));
	await at.screen.findByText(/doesn't have aaaaaaa/);
	assert.equal(at.screen.queryByRole("button", { name: "Let it pass" }) === null, true);
	await now(looked("there"));
	await at.screen.findByText(/has aaaaaaa/);
	await settled();
	await twice(at, "Let it pass", 350);
	await at.screen.findByText("1 done or dropped");
	const { decision, lost, branch } = calls(at, "decideStage").at(-1)!;
	assert.deepEqual([calls(at, "decideStage").length, decision, lost, branch], [2, "arrived", ["r1"], "main"]);
});

it("names a stage folder that stays, and why, also without a change", async () => {
	const id = "0198a7c2-1111-7000-8000-000000000001";
	const path = `/tmp/swarm-stages-501/_stage-${id}`;
	const { page: at } = await opened([["holds", { id, machine: "studio", path, pid: 999_999, host: "studio" }]]);
	await waitFor(() => assert.equal(at.screen.queryByRole("tab", { name: "Changes" }) === null, false), {
		timeout: 20_000,
	});
	await show(at);
	const text = document.querySelector("[role=tabpanel]:not([hidden])")!.textContent!;
	for (const part of [path, "on another machine", "may hold a password", "Delete it once nothing uses it"])
		assert.equal(text.includes(part), true, part);
});

it("keeps the head's words clear of its buttons in Vietnamese too", async () => {
	const { page: at } = await opened(ACCEPTED, "participant", "vi");
	const board = document.querySelector<HTMLElement>("[data-swarm-board]")!;
	board.style.boxSizing = "border-box";
	const state = document.querySelector("[data-swarm-state]")!;
	const words = state.firstChild as globalThis.Text;
	const idle = words.data;
	// 348: the narrowest with one row, a phone 380 wide.
	for (const width of [320, 348, 358, 400]) {
		board.style.width = `${width}px`;
		await after(100);
		for (const text of [idle, "10/16 đang làm"]) {
			words.data = text;
			assert.equal(state.scrollWidth <= state.clientWidth, true, `${width}: "${text}" is cut`);
		}
	}
	assert.equal(at.screen.queryAllByRole("tab").length, 3);
});

for (const ms of [50, 100, 200])
	it(`takes the first press on the rarer buttons too when it is held ${ms} ms`, async () => {
		const stages = [STAGES[0]!, { ...STAGES[1]!, branch: "main" }];
		const target = { ...TARGET, branch: "main" };
		const doing = { change: 1, stage: "Push", commit: sha("a") };
		const failing = (letter: string) => [submit(3, sha(letter)), check(3, sha(letter), "fail")];
		const { page: at } = await opened(
			[
				["approve", { revision: 1 }],
				propose(stages),
				["decideWorkflow", { name: "Release", version: 1, accept: true }],
				...[open("Stop button"), ...waiting(1, "a")],
				["decideStage", { ...doing, seen: 1, lost: [], ...target, decision: "approved" }],
				["begin", { run: "r1", doing: { ...doing, caller }, target }],
				["looked", { doing: { ...doing, caller }, arrived: ["there"] }],
				...[open("Photo picker"), ...waiting(2, "d"), open("Sign-ins kept"), ...failing("b"), ...failing("c")],
				propose([{ ...stages[0]!, items: ["other"] }, stages[1]!]),
			],
			"owner",
		);
		document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = "380px";
		await show(at);
		await hold(at, "Let it pass", ms);
		await waitFor(() => assert.equal(calls(at, "decideStage").at(-1)?.decision, "arrived"));
		await settled();
		await hold(at, "Send back", ms);
		await at.user.type(await at.screen.findByRole("textbox"), "Too wide");
		await settled();
		await hold(at, "Send back", ms);
		await waitFor(() => assert.equal(calls(at, "decideStage").at(-1)?.note, "Too wide"));
		await settled();
		await hold(at, "Drop", ms);
		await waitFor(() => assert.equal(calls(at, "dropChange").length, 1));
		await settled();
		await hold(at, "Decline", ms);
		await waitFor(() => assert.deepEqual(calls(at, "decideWorkflow").at(-1)?.accept, false));
		assert.equal(calls(at, "decideStage").length, 2);
	});

it("asks right under the title, and keeps the same room around each change's buttons", async () => {
	const { page: at } = await opened([
		...ACCEPTED,
		...[open("Stop button"), ...waiting(1, "a"), open("Sign-ins kept")],
		...["b", "c"].flatMap((letter) => [submit(2, sha(letter)), check(2, sha(letter), "fail")]),
		propose([{ ...STAGES[0]!, items: ["other"] }, STAGES[1]!]),
	]);
	const board = document.querySelector<HTMLElement>("[data-swarm-board]")!;
	await show(at);
	assert.ok(at.screen.getByText("Run Push for aaaaaaa?"));
	assert.ok(at.screen.getByText("Two commits failed. Let it go on?"));
	assert.ok(at.screen.getByText("Accept it for new changes?"));
	const rows = [...document.querySelectorAll("[data-swarm-change], [data-swarm-proposal]")];
	for (const width of [380, 800]) {
		board.style.width = `${width}px`;
		await after(100);
		const above = rows.map((row) => {
			const actions = row.querySelector("button")!.parentElement!;
			const [box, last] = [actions.getBoundingClientRect(), actions.previousElementSibling!.getBoundingClientRect()];
			assert.equal(
				row.getBoundingClientRect().bottom - box.bottom >= 12,
				true,
				`${width}: below ${row.textContent}`,
			);
			return Math.round(box.top - last.bottom);
		});
		assert.equal(above[0]! >= 8, true, `${width}: ${above}`);
		assert.deepEqual(above, Array(3).fill(above[0]), `${width}`);
	}
});

it("folds what a proposal leaves as it is, and hangs a wrapped line under its own text", async () => {
	const long = "Reload while a dialog is open and see that nothing typed before it is lost, twice in a row";
	const { page: at } = await opened([...ACCEPTED, propose([{ ...STAGES[0]!, items: ["narrow", long] }, STAGES[1]!])]);
	document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = "380px";
	await show(at);
	const shown = document.querySelector("[data-swarm-proposal] > pre")!;
	assert.deepEqual(
		[...shown.children].map((line) => line.textContent),
		["  Self-check", `+    • ${long}`],
	);
	const line = shown.querySelector("ins")!.lastElementChild!.firstChild!;
	const left = (at: number) => {
		const range = document.createRange();
		range.setStart(line, at);
		range.setEnd(line, at + 1);
		return range.getBoundingClientRect();
	};
	const start = left(0);
	const wrapped = Array.from({ length: long.length }, (_, i) => left(i)).filter(({ top }) => top > start.top + 5);
	assert.equal(wrapped.length > 0, true);
	assert.equal(Math.abs(Math.min(...wrapped.map(({ left }) => left)) - start.left) < 2, true);
	const whole = at.screen.getByText("Show the whole workflow");
	assert.equal(at.screen.getByText(/git push origin/).checkVisibility(), false);
	await at.user.click(whole);
	assert.equal(at.screen.getByText(/git push origin/).checkVisibility(), true);
});

/** Two changes that wait for approval, the tab open and at rest. */
async function twoWaiting() {
	const { page: at, now } = await opened([
		...ACCEPTED,
		...[open("Stop button"), ...waiting(1, "a"), open("Sign-ins kept"), ...waiting(2, "b")],
	]);
	await show(at);
	const approve = (change: number) =>
		document.querySelector<HTMLElement>(`[data-swarm-change='${change}'] [data-swarm-buttons] button`)!;
	const sent = () => calls(at, "decideStage").length;
	const refusedNow = () =>
		at.screen.queryAllByRole("status").some((one: HTMLElement) => /^This just/.test(one.textContent!));
	return { at, now, approve, sent, refusedNow };
}

/** Something above the board, `height` high. */
function above() {
	const one = document.createElement("div");
	document.querySelector("[data-swarm-board]")!.parentElement!.prepend(one);
	return (height: number) => {
		one.style.height = `${height}px`;
	};
}

it("counts a held press from when it began, and says when it takes none", async () => {
	const { at, approve, sent, refusedNow } = await twoWaiting();
	const grow = above();
	await settled();
	await at.user.mouse.move(approve(1));
	// It moves a little while it is held, and stays under the pointer.
	await at.user.mouse.down();
	grow(4);
	await after(100);
	await at.user.mouse.up();
	await after(50);
	assert.deepEqual([sent(), refusedNow()], [0, true]);
	const { top } = approve(1).getBoundingClientRect();
	// Begun too soon after it, and held until long after.
	await at.user.mouse.down();
	await settled();
	await at.user.mouse.up();
	await after(50);
	assert.deepEqual([sent(), refusedNow()], [0, true]);
	await waitFor(() => assert.equal(refusedNow(), false), { timeout: 5_000 });
	assert.equal(Math.abs(approve(1).getBoundingClientRect().top - top) < 1, true);
	// At rest, but it moves right before a long press ends.
	await at.user.mouse.down();
	await after(1_000);
	grow(8);
	await at.user.mouse.up();
	await after(50);
	assert.deepEqual([sent(), refusedNow()], [0, true]);
	await settled();
	await at.user.mouse.down();
	await after(1_000);
	await at.user.mouse.up();
	await waitFor(() => assert.equal(sent(), 1));
});

it("takes no press after something above the board moved it, but one after a person scrolled", async () => {
	const { at, approve, sent } = await twoWaiting();
	document.querySelector<HTMLElement>("[data-swarm-board]")!.style.paddingBlockEnd = "2000px";
	const grow = above();
	await settled();
	grow(60);
	await at.user.click(approve(2));
	await after(200);
	assert.equal(sent(), 0);
	await settled();
	const { top } = approve(2).getBoundingClientRect();
	document.documentElement.scrollTop += 40;
	await after(50);
	assert.equal(Math.abs(approve(2).getBoundingClientRect().top - top) > 20, true);
	await at.user.click(approve(2));
	await waitFor(() => assert.equal(sent(), 1));
});

it("takes a press on a button that stays where it is while the list above it keeps growing", async () => {
	const { at, approve, sent } = await twoWaiting();
	document.querySelector<HTMLElement>("[data-swarm-board]")!.style.paddingBlockEnd = "2000px";
	const list = document.querySelector<HTMLElement>("[data-swarm-change='1']")!;
	const more = document.createElement("div");
	more.style.height = "2000px";
	list.before(more);
	approve(2).scrollIntoView({ block: "center" });
	await settled();
	const { top } = approve(2).getBoundingClientRect();
	const from = document.documentElement.scrollTop;
	let height = 2000;
	const grows = setInterval(() => {
		height += 20;
		more.style.height = `${height}px`;
	}, 60);
	try {
		await settled();
		assert.equal(document.documentElement.scrollTop > from + 100, true);
		assert.equal(Math.abs(approve(2).getBoundingClientRect().top - top) < 2, true);
		await at.user.mouse.move(approve(2));
		await at.user.mouse.down();
		await after(100);
		await at.user.mouse.up();
		await waitFor(() => assert.equal(sent(), 1));
	} finally {
		clearInterval(grows);
	}
});

/** Three changes that failed twice and wait for a person's word, below two that wait for approval. */
const FAILED: Act[] = [3, 4, 5].flatMap((n, at) =>
	[0, 1].flatMap((again) => {
		const [bad, good] = ["01234567"[at * 2 + again]!, "89abcdef"[at * 2 + again]!];
		return [submit(n, sha(bad)), check(n, sha(bad), "fail"), ...waiting(1, good)];
	}),
);
for (const width of [380, 800])
	for (const then of [100, 300, 500])
		for (const first of ["Drop", "Accept"] as const)
			it(`decides one thing by a double press on ${first} at the end of the page, ${width} wide, ${then} ms after`, async () => {
				const acts =
					first === "Drop"
						? [...[1, 2, 3, 4, 5].map((n) => open(`Change ${n}`)), ...waiting(2, "e"), ...FAILED]
						: [
								...[1, 2, 3].flatMap((n) => [open(`Change ${n}`), ...waiting(n, "abc"[n - 1]!)]),
								["propose", { name: "Other", stages: STAGES, why: "So", by: "coordinator" }] as Act,
							];
				const { page: at } = await opened([...ACCEPTED, ...acts], "owner");
				await at.setViewport({ width, height: 600, phone: width === 380 });
				await show(at);
				const last = () => (at.screen.getAllByRole("button", { name: first }) as HTMLElement[]).at(-1)!;
				const toEnd = async () => {
					document.documentElement.scrollTop = document.documentElement.scrollHeight;
					await settled();
				};
				await toEnd();
				if (first === "Drop") {
					// From then on the line of the closed ones is there.
					await at.user.click(last());
					await waitFor(() => assert.equal(calls(at, "dropChange").length, 1));
					await toEnd();
				}
				const button = last();
				const { left, top, width: wide, height } = button.getBoundingClientRect();
				const from = document.documentElement.scrollTop;
				await at.user.mouse.move(button);
				await at.user.mouse.down();
				await at.user.mouse.up();
				await waitFor(() => assert.equal(button.isConnected, false), { interval: 10 });
				await after(then);
				assert.ok(document.documentElement.scrollTop < from, "the browser scrolled back");
				const under = document.elementFromPoint(left + wide / 2, top + height / 2)?.closest("button")?.textContent;
				assert.equal(under, first === "Drop" ? "Drop" : "Approve Push", "what came under the pointer");
				await at.user.mouse.down();
				await at.user.mouse.up();
				await settled();
				const decided = ["dropChange", "decideWorkflow", "decideStage"].map((method) => calls(at, method).length);
				assert.deepEqual(decided, first === "Drop" ? [2, 0, 0] : [0, 1, 0]);
			});

it("takes a press on a button that stays where it is when another change comes to wait below it", async () => {
	const { page: at, now } = await opened([
		...ACCEPTED,
		open("Stop button"),
		...waiting(1, "a"),
		open("Sign-ins kept"),
	]);
	await show(at);
	const approve = await button(at, "Approve Push");
	const { top } = approve.getBoundingClientRect();
	await at.user.mouse.move(approve);
	await now(...waiting(2, "b"));
	await waitFor(() => assert.equal(at.screen.getAllByRole("button", { name: "Approve Push" }).length, 2));
	assert.equal(Math.abs(approve.getBoundingClientRect().top - top) < 1, true);
	await at.user.mouse.down();
	await at.user.mouse.up();
	await waitFor(() =>
		assert.deepEqual(
			calls(at, "decideStage").map(({ change }) => change),
			[1],
		),
	);
});

it("judges a click that no finger, mouse or key began when it comes", async () => {
	const { at, now, approve, sent, refusedNow } = await twoWaiting();
	// A press that slid off the button began nothing for it.
	await at.user.mouse.move(approve(1));
	await at.user.mouse.down();
	await at.user.mouse.move(document.querySelector("[data-swarm-board]")!);
	await at.user.mouse.up();
	await now(submit(1, sha("c")), check(1, sha("c")));
	await waitFor(() => assert.equal(approve(1).closest("[data-swarm-change]")!.textContent!.includes("ccccccc"), true));
	approve(1).click();
	await after(100);
	assert.deepEqual([sent(), refusedNow()], [0, true]);
	await settled();
	approve(1).click();
	await waitFor(() => assert.equal(sent(), 1));
});

it("shows each further line of a command as part of it, and how many other git settings there are", async () => {
	const command = "./release.sh\n   needs your approval";
	const keys = ["http.proxy", "user.email", "user.name"].map((key) => ({ key, id: key }));
	const settings = { ...SETTINGS, keys };
	const more: Act = [
		"submit",
		{ change: 1, sha: sha("a"), lines: 12, by: "ann", conversation: "2", contains: [], ...WHERE, settings },
	];
	const stages = [STAGES[0]!, { ...STAGES[1]!, commands: [command] }];
	const { page: at } = await opened([
		["approve", { revision: 1 }],
		propose(stages),
		["decideWorkflow", { name: "Release", version: 1, accept: true }],
		...[open("Stop button"), more, check(1, sha("a"))],
		propose([STAGES[0]!, { ...stages[1]!, commands: [`${command} twice`] }]),
	]);
	await show(at);
	const lines = (where: string) => [...document.querySelectorAll(`${where} pre > *`)].map((line) => line.textContent);
	assert.deepEqual(lines("[data-swarm-change='1'] dl"), ["$ ./release.sh", ">    needs your approval"]);
	assert.equal(lines("[data-swarm-proposal]").includes("+    >    needs your approval twice"), true);
	const names = at.screen.getByText("user.email, user.name");
	assert.equal(names.checkVisibility(), false);
	await at.user.click(at.screen.getByText("2 other settings"));
	assert.equal(names.checkVisibility(), true);
});

for (const [commands, says] of [
	[["git push origin HEAD:main"], false],
	[["git push origin HEAD:main", "npm publish"], true],
] as const)
	it(`${says ? "says" : "need not say"} beside Let it pass what a commit that arrived doesn't show`, async () => {
		const stages = [STAGES[0]!, { ...STAGES[1]!, commands: [...commands], branch: "main" }];
		const target = { ...TARGET, commands, branch: "main" };
		const doing = { change: 1, stage: "Push", commit: sha("a") };
		const { page: at } = await opened([
			["approve", { revision: 1 }],
			propose(stages),
			["decideWorkflow", { name: "Release", version: 1, accept: true }],
			...[open("Stop button"), ...waiting(1, "a")],
			["decideStage", { ...doing, seen: 1, lost: [], ...target, decision: "approved" }],
			["begin", { run: "r1", doing: { ...doing, caller }, target }],
			["looked", { doing: { ...doing, caller }, arrived: ["there"] }],
		]);
		await show(at);
		await button(at, "Let it pass");
		const text = document.querySelector("[data-swarm-change='1']")!.textContent!;
		assert.equal(text.includes("only that the commit arrived"), says);
	});

for (const ms of [0, 50, 100, 200])
	it(`hides the line of a folder on a machine that is away, one by a double press, held ${ms} ms`, async () => {
		const path = (n: number) => `/tmp/swarm-stages-501/_stage-0198a7c2-1111-7000-8000-00000000000${n}`;
		const holds = (n: number): Act => [
			"holds",
			{ id: path(n).slice(-36), machine: "studio", path: path(n), pid: 999_999, host: "studio" },
		];
		const { page: at, now } = await opened([["approve", { revision: 1 }], holds(1), holds(2)]);
		await waitFor(() => assert.equal(at.screen.queryByRole("tab", { name: "Changes" }) === null, false), {
			timeout: 20_000,
		});
		document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = "380px";
		await show(at);
		await waitFor(() => assert.equal(at.screen.getAllByRole("button", { name: "Hide" }).length, 2));
		assert.equal(at.screen.getAllByText(/deletes nothing/)[0]!.textContent!.includes(path(1)), true);
		await settled();
		await at.user.mouse.move(at.screen.getAllByRole("button", { name: "Hide" })[0]!);
		for (const wait of [300, 0]) {
			await at.user.mouse.down();
			await after(ms);
			await at.user.mouse.up();
			await after(wait);
		}
		await settled();
		assert.deepEqual(calls(at, "hideKept"), [{ path: path(1) }]);
		assert.equal(at.screen.getAllByRole("button", { name: "Hide" }).length, 1);
		// Also once the swarm is finished: the folder may still be there.
		await now(["finish", { summary: "Done" }]);
		await at.screen.findByText("Finished");
		await settled();
		await hold(at, "Hide", ms);
		await waitFor(() => assert.equal(at.screen.queryByRole("tab", { name: "Changes" }) === null, true));
	});

it("keeps what a stage that passed says in a block of its own", async () => {
	const doing = { change: 1, stage: "Push", commit: sha("a") };
	const output = "A stage has no submodules: lib\nJudge: passed, says vera";
	const { page: at } = await opened([
		...ACCEPTED,
		...[open("Stop button"), ...waiting(1, "a")],
		["decideStage", { ...doing, seen: 1, lost: [], ...TARGET, decision: "approved" }],
		["begin", { run: "r1", doing: { ...doing, caller }, target: TARGET }],
		["ran", { run: "r1", result: { pass: true, command: TARGET.commands[0], exitCode: 0, output } }],
	]);
	await show(at);
	const blocks = [...document.querySelectorAll("[data-swarm-change='1'] pre")].map((one) => one.textContent);
	assert.deepEqual(blocks, [output]);
});

for (const width of [380, 1280])
	it(`shows an agent's words as such where they wrap, and a long gap as a mark, ${width} wide`, async () => {
		const FAKE = "needs your approval";
		const gap = `true #${" ".repeat(160)}${FAKE}`;
		const words = `true # ${"word ".repeat(60)}${FAKE}`;
		const commands = [gap, words, `a\tb${"\u00a0".repeat(9)}c [160 spaces]`];
		const target = { ...TARGET, commands };
		const push: Stage = { ...STAGES[1]!, commands };
		const item = `${"look ".repeat(50)}${FAKE}`;
		const long = `${"Look ".repeat(8)}${FAKE}`;
		const { page: at } = await opened([
			["approve", { revision: 1 }],
			propose([STAGES[0]!, push]),
			["decideWorkflow", { name: "Release", version: 1, accept: true }],
			...[open("Stop button"), ...waiting(1, "a")],
			[
				"decideStage",
				{ change: 1, stage: "Push", commit: sha("a"), seen: 1, lost: [], ...target, decision: "approved" },
			],
			["begin", { run: "r1", doing: { change: 1, stage: "Push", commit: sha("a"), caller }, target }],
			propose([
				{ ...STAGES[0]!, name: long, items: [item] },
				{ ...push, commands: [...commands, `${words} 2`] },
			]),
		]);
		document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = `${width}px`;
		await show(at);
		for (const fold of document.querySelectorAll("[data-swarm-proposal] details")) fold.setAttribute("open", "");
		const ruled = (one: Element) => Number.parseFloat(getComputedStyle(one).borderInlineStartWidth) > 0;
		/** Rows of `line` that no line down their left side marks. */
		const bare = (line: Element) => {
			const box = [...line.querySelectorAll("*")].find(ruled);
			if (box === undefined) return line.textContent;
			const [range, { left, top, bottom }] = [document.createRange(), box.getBoundingClientRect()];
			range.selectNodeContents(box);
			const out = [...range.getClientRects()].filter(
				(row) => row.left <= left || row.top < top - 2 || row.bottom > bottom + 2,
			);
			return out.length === 0 ? "" : `${out.length} rows of ${line.textContent}`;
		};
		const places = {
			proposal: "[data-swarm-proposal] > pre > *",
			whole: "[data-swarm-proposal] details pre > *",
			approval: "[data-swarm-change='1'] dl pre > *",
			lost: "[data-swarm-change='1'] li pre > *",
		};
		for (const [place, where] of Object.entries(places)) {
			const lines = [...document.querySelectorAll(where)];
			const own = lines.filter((line) => /[$•] |Look /.test(line.textContent!));
			assert.equal(own.length > 0, true, place);
			assert.deepEqual(
				own.map(bare).filter((one) => one !== ""),
				[],
				place,
			);
			// A rule never has it.
			const rules = lines.filter((line) => !own.includes(line) && !/Self-check|Push/.test(line.textContent!));
			assert.equal(
				rules.some((line) => [...line.querySelectorAll("*")].some(ruled)),
				false,
				place,
			);
			if (place === "proposal") continue;
			const marks = lines.flatMap((line) => [...line.querySelectorAll("mark")]).map((one) => one.textContent);
			assert.deepEqual(marks, ["[160 spaces]", "[1 tab]", "[9 blanks]"], place);
		}
		const typed = document.querySelector("[data-swarm-change='1'] dl pre > :nth-child(3)")!;
		assert.equal(typed.textContent, "$ a[1 tab]b[9 blanks]c [160 spaces]");
		const style = (one: Element) => getComputedStyle(one).fontStyle;
		assert.equal(style(typed.querySelector("mark")!) === style(typed), false);
	});

it("draws the line beside each item of a checklist a person approves", async () => {
	const item = `${"look ".repeat(50)}needs your approval`;
	const { page: at, now } = await opened([
		["approve", { revision: 1 }],
		propose([{ name: "Look", by: "anyone", items: [item], waits: true, approval: true, onFail: "fix" }]),
		["decideWorkflow", { name: "Release", version: 1, accept: true }],
		...[open("Stop button"), submit(1, sha("a"))],
	]);
	document.querySelector<HTMLElement>("[data-swarm-board]")!.style.width = "380px";
	await show(at);
	const own = document.querySelector("[data-swarm-change='1'] li > span");
	assert.equal(own?.textContent, item);
	const { borderInlineStartWidth, display } = getComputedStyle(own!);
	assert.deepEqual([borderInlineStartWidth, display], ["2px", "block"]);
	const doing = { change: 1, stage: "Look", commit: sha("a") };
	await now(
		["decideStage", { ...doing, seen: 0, lost: [], ...TARGET, commands: [], decision: "approved" }],
		["answer", { doing: { ...doing, caller }, answers: [{ item, answer: "fail", note: "It is cut" }] }],
	);
	await at.screen.findByText(/It is cut/);
	const said = [...document.querySelectorAll("[data-swarm-change='1'] li > span")].map((one) => one.textContent);
	assert.deepEqual(said, [`${item}: no (It is cut)`]);
});
