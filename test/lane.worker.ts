// The worker facet of a plugin stages.test.ts makes: stands in for the Lane plugin's tool, only while the file its
// environment names is there when the worker starts, and writes down there what it ran.
import { appendFileSync, existsSync } from "node:fs";
import { defineFacet, int, obj, str } from "@earendil-works/pi-roam/v1";
import { defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const log = () => process.env.SWARM_TEST_LANE ?? "";
const run = defineTool({
	name: "beowulf__lane__tools__run",
	description: "Runs a heavy command.",
	parameters: obj({ command: str(), timeout: int() }),
	structuredOutputSchema: obj({ exitCode: int(), output: str() }, { open: true }),
	execute: async (args, api, context) => {
		appendFileSync(log(), `${args.timeout}\n`);
		const { structuredOutput, diagnostics } = await api.executeTool("bash", args, context);
		if (structuredOutput === undefined) throw new Error(diagnostics.map(({ message }) => message).join());
		return answered(structuredOutput as { exitCode: number; output: string });
	},
});

export default defineFacet((_host, self) => {
	if (existsSync(log()))
		self.contribute(HarnessPlugins, [defineExtension({ name: "beowulf.test-lane", tools: [run] })]);
});
