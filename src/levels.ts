// The model of a level (easy, medium, hard), as Beowulf's Utils plugin has them. `Levels` repeats its contract.worker.ts:
// Chord finds it by name and version, so Utils need not be installed.
import { type Context, checkValue, method, nul, obj, plugin, union, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { Level } from "../contract.ts";

export const Levels = plugin("beowulf.utils").local("levels", {
	version: 1,
	params: {},
	members: { pick: method(obj({ level: Level, thinking: ThinkingLevel }), union([ModelChoice, nul()])) },
});

/** How long finding Utils and its answer may take. Where it works it answers at once. */
const LOOK_MS = 2_000;

/** The model of `level` now; null when the level has none this session may use, or Utils is missing or broken. */
export async function levelModel(level: Level, api: ToolExecutionApi, context: Context): Promise<ModelChoice | null> {
	const { thinkingLevel: thinking } = await api.agent(context);
	const answer = await chord(
		async (ctx) => (await ctx.get(Levels, {}, { readyTimeout: LOOK_MS })).pick({ level, thinking }, ctx),
		withAbortSignal(AbortSignal.timeout(LOOK_MS), context),
	).catch(() => null);
	context.abortSignal?.throwIfAborted();
	return checkValue(ModelChoice, answer) === undefined ? answer : null;
}

/** What an agent is told of a level that gave no model: `instead` is what happens now. */
export const unused = (level: Level, instead: string) => `Level ${level} gave no model, so ${instead}.`;
