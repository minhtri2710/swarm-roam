// The worker facet of a plugin session.test.ts makes: it blocks bash commands that say "gated".
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const gate = hook(ToolTask, {
	beforeTool: (call) =>
		call.name === "bash" && String(call.arguments.command).includes("gated")
			? { block: "the test gate says no" }
			: undefined,
});

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [defineExtension({ name: "beowulf.test-bash-gate", hooks: [gate] })]);
});
