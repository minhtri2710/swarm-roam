// The model of a level (easy, medium, hard), as Beowulf's Utils plugin has them. `Levels` repeats its contract.worker.ts:
// Chord finds it by name and version, so Utils need not be installed.
import { type Context, isChordError, method, nul, obj, plugin, union } from "@earendil-works/pi-roam/v1";
import { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { Level } from "../contract.ts";

export const Levels = plugin("beowulf.utils").local("levels", {
	version: 1,
	params: {},
	members: { pick: method(obj({ level: Level, thinking: ThinkingLevel }), union([ModelChoice, nul()])) },
});

/** How long to look for Utils. Where it is loaded it answers at once. */
const LOOK_MS = 2_000;

/** The model of `level` now; null without Utils, or when the level has no model this session may use. */
export async function levelModel(level: Level, api: ToolExecutionApi, context: Context): Promise<ModelChoice | null> {
	const { thinkingLevel: thinking } = await api.agent(context);
	return chord(async (ctx) => {
		const levels = await ctx.get(Levels, {}, { readyTimeout: LOOK_MS }).catch((error) => {
			if (isChordError(error) && error.code === "unavailable") return undefined;
			throw error;
		});
		return (await levels?.pick({ level, thinking }, ctx)) ?? null;
	}, context);
}
