// The settings on page stand-ins: the switch says what it does and sends the change.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { FIRST_SETTINGS, SettingsKind } from "../contract.ts";
import { SETTINGS_READ, SettingsPart } from "../settings.tsx";

const pi = ids.workspace("pi");
const thing = ids.thing("s1", SettingsKind);
const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

function Shown() {
	const hold = useThing(SettingsKind, pi, thing, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<SettingsPart held={hold.held} kept={null} readOnly={false} route={NO_ROUTE} thing={thing} workspace={pi} />
	) : null;
}

it("is off at first, and a person turns it on", async () => {
	page = await pageStandIns(
		{
			builtIns: ["things", "transcript", "mentions", "preferences"],
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing, kind: SettingsKind.name, name: "Swarm", ticks: ["read", "edit"] }],
			},
			serve: [
				standIn(SettingsKind, ({ self, answer }) => ({
					settings: () => standInValue(FIRST_SETTINGS).watch(self),
					set: (args, ctx) => answer("set", args, ctx),
				})),
			],
			answers: () => null,
		},
		context,
	);
	page.render(<Shown />);
	const sw = await page.screen.findByRole("switch", { name: /Start swarms without approval/ });
	assert.equal(sw.getAttribute("aria-checked"), "false");
	await page.user.click(sw);
	await waitFor(() =>
		assert.deepEqual(
			page!.log.calls.map(({ method, args }) => [method, args]),
			[["set", { auto: true }]],
		),
	);
	assert.deepEqual(page.errors, []);
});
