// The plan card in the whole app, with the pane beside the chat closed at first: opening the board there makes the chat
// narrower, and the card's buttons slide under the pointer.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	sessionOf,
	ThingsList,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, RequestOutcomeOf, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	agentAsks,
	BROWSER_SKIP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { PlanCard, SwarmKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PLAN = {
	goal: "Ship the importer",
	members: [
		{ name: "ann", brief: "Write the parser" },
		{ name: "vera", brief: "Check it", verifier: true },
	],
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A session whose agent answered once and then raised the card of a plan. `end`: how the card ended. */
async function planned(page: OpenedPage) {
	const { host } = page.server;
	const by = { kind: "person", person: page.as.person } as const;
	const pi = await host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(
		page.server,
		{ workspace: pi, by: page.as, script: Array.from({ length: 5 }, () => "Done.") },
		context,
	);
	return host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const input = { model: { provider, model: ids.model("faux-1"), thinking: "off" } } as const;
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: pi, name: "Importer", input, by },
			ctx,
		);
		const session = sessionOf(workspace)!;
		const { list } = await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
		const [row] = (await until(list, ({ rows }) => rows.length > 0, ctx)).rows;
		const agent = withTicks(await ctx.get(AgentKind.contract, { workspace, thing: idOf(AgentKind, row!)! }), "read")!;
		const plugin = { kind: "plugin", plugin: ids.plugin("beowulf.swarm") } as const;
		const go = { text: "Go.", author: { ...plugin, name: "Test" }, requestId: "go", whenBusy: "steer" } as const;
		await (await ctx.get(SessionControl, { session })).send(go, ctx);
		await until(
			agent.conversations,
			({ rows }) => rows.some(({ name, run }) => name === "main" && run.kind === "idle"),
			ctx,
		);
		const { thing } = await makeThing(
			things,
			SwarmKind,
			{ workspace, name: "Importer", input: PLAN, by: plugin },
			ctx,
		);
		const card = { swarm: thing, revision: 1, goal: PLAN.goal, members: ["ann", "vera"] };
		const request = await agentAsks(host, session, PlanCard, { input: card, why: "" }, context);
		const end = () =>
			host.root(async (ctx) => {
				const now = await until((await ctx.get(RequestOutcomeOf, { request })).outcome, () => true, ctx);
				return now.kind === "resolved" ? (now.result as { text: string }).text : now.kind;
			}, context);
		return { path: `/w/${pi}/${workspace}`, end };
	}, context);
}

// The place in the old Open, from its left, and what slides under it: at 1960 none of the card's buttons does.
for (const [width, name, from] of [
	[1050, "Not now", 122],
	[1120, "Not now", 122],
	[1330, "Not now", 56],
	[1960, undefined, 64],
] as const)
	it(
		`decides nothing by a double press on Open the board, ${width} wide`,
		{ skip: BROWSER_SKIP, timeout: 40_000 },
		async () => {
			const viewport = { width, height: 900, phone: false };
			const page = await openPage({ plugins: [ROOT, TEST_MODEL_PROVIDER], as: owner, viewport }, context);
			try {
				const { browser } = page;
				const card = await planned(page);
				const find = (text: string) =>
					`[...document.querySelectorAll("[data-swarm-card] button")].find((one) => one.textContent === "${text}")`;
				const press = async (at: { x: number; y: number }, clickCount: number) => {
					for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
						await browser.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount });
				};
				await page.open(card.path);
				await browser.wait(`${find("Approve and start")} !== undefined`);
				await wait(1000);
				const at = await browser.evaluate<{ x: number; y: number }>(
					`(() => { const r = ${find("Open the board")}.getBoundingClientRect(); return { x: r.x + ${from}, y: r.y + r.height / 2 }; })()`,
				);
				await press(at, 1);
				await browser.wait('document.querySelector("[data-swarm-board]") !== null');
				await wait(150);
				const under = `document.elementFromPoint(${at.x}, ${at.y})?.closest("button")?.textContent`;
				assert.equal(await browser.evaluate(under), name, "what slid under the pointer");
				await press(at, 2);
				await wait(1500);
				assert.equal(await card.end(), "open");
				if (name === undefined) return;
				await press(at, 1);
				await browser.wait(`${find(name)} === undefined`);
				assert.equal(await card.end(), name);
			} finally {
				await page.close(context);
			}
		},
	);

it(
	"decides nothing by a press where Open the board was before the pane's divider was dragged",
	{
		skip: BROWSER_SKIP,
		timeout: 40_000,
	},
	async () => {
		const viewport = { width: 1900, height: 900, phone: false };
		const page = await openPage({ plugins: [ROOT, TEST_MODEL_PROVIDER], as: owner, viewport }, context);
		try {
			const { browser } = page;
			const card = await planned(page);
			const mouse = (type: string, x: number, y: number, buttons = 0) =>
				browser.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
			const press = async (x: number, y: number) => {
				for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await mouse(type, x, y);
			};
			const middle = (one: string) =>
				browser.evaluate<{ x: number; y: number }>(
					`(() => { const r = ${one}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(300, r.height / 2) }; })()`,
				);
			const open =
				'[...document.querySelectorAll("[data-swarm-card] button")].find((one) => one.textContent === "Open the board")';
			await page.open(card.path);
			await browser.wait(`${open} !== undefined`);
			await wait(1000);
			const first = await middle(open);
			await press(first.x, first.y);
			await browser.wait('document.querySelector("[data-swarm-board]") !== null');
			await wait(1000);
			const before = await middle(open);
			const divider = await middle('document.querySelector("[data-pane-divider][data-direction=row]")');
			await mouse("mouseMoved", divider.x, divider.y);
			await mouse("mousePressed", divider.x, divider.y, 1);
			for (let step = 1; step <= 8; step++) await mouse("mouseMoved", divider.x + 32 * step, divider.y, 1);
			await mouse("mouseReleased", divider.x + 256, divider.y);
			await wait(500);
			const under = `document.elementFromPoint(${before.x}, ${before.y})?.closest("button")?.textContent`;
			assert.equal(await browser.evaluate(under), "Approve and start");
			await press(before.x, before.y);
			await wait(1500);
			assert.equal(await card.end(), "open");
			await press(before.x, before.y);
			await browser.wait(`${open} === undefined`);
			assert.equal(await card.end(), "Approved");
		} finally {
			await page.close(context);
		}
	},
);
