// A session with a stand-in for Utils beside it, or without one, and what its levels say.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	builtInPlugin,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** What the stand-in does instead of an answer, by the model's id a level is set to. */
export const FAULTS = ["hangs", "throws", "nonsense", "nothing"];

export type LevelsSession = {
	readonly server: TestServer;
	readonly h: TestHarness;
	/** Sets each level's model by its id, all at once; `{}`: none is set. */
	levels(models: Readonly<Record<string, string>>): Promise<void>;
	close(): Promise<void>;
};

export async function levelsSession(utils: "with Utils" | "without Utils"): Promise<LevelsSession> {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "levels-")));
	const standIn = join(dir, "utils");
	mkdirSync(standIn);
	copyFileSync(join(ROOT, "test", "utils.worker.ts"), join(standIn, "worker.ts"));
	const manifest = { name: "beowulf.utils", version: "1.0.0", title: "Utils", description: "Levels.", icon: "build" };
	writeFileSync(join(standIn, "plugin.json"), JSON.stringify(manifest));
	const file = join(dir, "levels.json");
	process.env.TEST_LEVELS = file;
	const own = utils === "with Utils" ? [ROOT, standIn] : [ROOT];
	const server = await testServer({ plugins: [...own, TEST_MODEL_PROVIDER] }, context);
	const plugins = [...own, builtInPlugin("subagents")];
	const h = await testHarness(server, { plugins, settings: "agent thing" }, context);
	const { durable } = await h.harness(context);
	const { model } = await (await durable.conversation(ROOT_CONVERSATION_ID, context))!.agent(context);
	const choice = (id: string) => ({ provider: model!.provider, model: id }) as Partial<ModelChoice>;
	const levels: LevelsSession["levels"] = async (models) =>
		writeFileSync(
			file,
			JSON.stringify(Object.fromEntries(Object.entries(models).map(([level, id]) => [level, choice(id)]))),
		);
	await levels({});
	return {
		server,
		h,
		levels,
		close: async () => {
			await h.close(context);
			await server.close(context);
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
