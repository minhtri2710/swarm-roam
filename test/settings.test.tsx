// The settings on a real server: the switch says what it does and sends the change.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { SettingsKind } from "../contract.ts";
import { SETTINGS_READ, SettingsPart } from "../settings.tsx";

const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };

it("is off at first, and a person turns it on", async () => {
	const page = await componentPage({ as: "admin", builtIns: ["things", "transcript", "mentions", "preferences"] });
	const { team } = page;
	const thing = await page.make(SettingsKind, { name: "Swarm" });
	function Shown() {
		const hold = useThing(SettingsKind, team, thing, SETTINGS_READ);
		return hold.kind === "ready" ? (
			<SettingsPart held={hold.held} kept={null} readOnly={false} route={NO_ROUTE} thing={thing} workspace={team} />
		) : null;
	}
	page.render(<Shown />);
	const sw = await page.screen.findByRole("switch", { name: /Start swarms without approval/ });
	assert.equal(sw.getAttribute("aria-checked"), "false");
	await page.user.click(sw);
	await waitFor(() => assert.equal(page.calls.log.length, 1));
	assert.deepEqual(
		page.calls.log.map(({ method, args }) => [method, args]),
		[["set", [{ auto: true }]]],
	);
	await waitFor(() => assert.equal(sw.getAttribute("aria-checked"), "true"));
	assert.deepEqual(page.errors, []);
});
