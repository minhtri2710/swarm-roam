// Stands in for Beowulf's Utils: its contract written out, its levels from the file `TEST_LEVELS` names. A model's id can be a fault.
import { readFileSync } from "node:fs";
import { defineFacet, method, nul, obj, oneOf, plugin, union } from "@earendil-works/pi-roam/v1";
import { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";

const Level = oneOf("easy", "medium", "hard");
const Levels = plugin("beowulf.utils").local("levels", {
	version: 1,
	params: {},
	members: { pick: method(obj({ level: Level, thinking: ThinkingLevel }), union([ModelChoice, nul()])) },
});

export default defineFacet((host) => {
	host.serve(Levels, () => ({
		pick: async ({ level, thinking }) => {
			const model = JSON.parse(readFileSync(process.env.TEST_LEVELS!, "utf8"))[level];
			// Longer than anyone waits, but not so long that the session's end waits for it.
			if (model?.model === "hangs") await new Promise((done) => setTimeout(done, 6_000));
			if (model?.model === "throws") throw new Error("The test's levels are broken");
			if (model?.model === "nonsense") return { foo: 1 } as never;
			if (model?.model === "nothing") return undefined as never;
			return model === undefined ? null : { thinking, ...model };
		},
	}));
});
