// Stands in for Beowulf's Utils: its contract written out, its levels from the file `TEST_LEVELS` names.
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
			return model === undefined ? null : { thinking, ...model };
		},
	}));
});
