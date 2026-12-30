import { contribute, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { GenerationTask, hook, section, ToolTask, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	againAll,
	againWhen,
	SessionHarness,
	SessionSettings,
	thingHarness,
	thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { SettingsKind, SwarmKind } from "./contract.ts";
import { swarmPlugin } from "./plugin.ts";
import { PlanCards } from "./src/cards.ts";
import { coordinatorRules, SPAWN } from "./src/prompts.ts";
import { swarmTools } from "./src/tools.ts";
import { WaitCards } from "./src/waits.ts";

export default defineFacet((host) => {
	contribute(host, swarmPlugin.id("agents"), (self) => {
		const settings = self.registry(SessionSettings);
		const cards = new PlanCards(self);
		const waits = new WaitCards(self);
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		let auto = () => false;
		let waiting: () => readonly string[] = () => [];
		thingHarness(self, SettingsKind, (things) => {
			const held = things.at(-1);
			auto = () => (held && withTicks(held.ref, "read")?.settings.value.auto) ?? false;
			return {};
		});
		thingTools(self, SwarmKind, {
			description:
				"Swarms: a team of subagents on one goal, with a plan people approve, git worktrees, tasks and checks.",
			instructions:
				"For work that splits into parts for several agents. plan makes the swarm; show it with " +
				"pi__things__workspace__open({ thing: swarm }) and, unless the answer says approved, end your turn: a person approves it " +
				"there or on the card the plan puts in the conversation. Then start " +
				"gives the arguments to spawn its members with.",
			tools: ({ here }) =>
				swarmTools(
					here,
					settings,
					{ auto: () => auto(), waiting: () => waiting(), cards },
					() => runtime.value.session,
					async (api, context) =>
						(await harness.value?.location(conversationKey(api.conversationId), context))?.machine,
				),
		});
		thingHarness(self, SwarmKind, (things) => {
			const readable = things.flatMap(({ thing, depth, ref }) => {
				const read = withTicks(ref, "read");
				return read === undefined ? [] : [{ thing, depth, swarm: read.swarm, flow: read.flow }];
			});
			cards.follow(readable);
			waits.follow(readable);
			waiting = () =>
				readable
					.filter(({ swarm: { value } }) => !value.approved && value.finished === undefined)
					.map(({ thing }) => thing);
			const active = readable.filter(({ swarm }) => swarm.value.finished === undefined);
			/** Members a start named, whom a stop or a new plan reached before they were spawned, wait for the approval too. */
			const heldSpawn = hook(ToolTask, {
				beforeTool: ({ name: tool, arguments: { name } }) => {
					if (tool !== SPAWN) return undefined;
					const of = readable.filter(
						({ swarm: { value } }) =>
							value.finished === undefined && value.members.some((one) => one.started && one.name === name),
					);
					if (of.length === 0 || of.some(({ swarm }) => swarm.value.approved)) return undefined;
					return {
						block:
							`Swarm ${of[0]!.thing} isn't approved any more: a person stopped it, or its plan changed. Spawn none of its ` +
							"members now. End your turn; once a person approves it again on the board, call start again.",
					};
				},
			});
			return {
				hooks: [heldSpawn, hook(GenerationTask, { onRunEnd: () => waits.askAgain() })],
				prompt: [
					section("swarm", ({ conversationId }) => {
						const now = settings.value;
						const main = now?.known && now.main === conversationKey(conversationId);
						return main && active.length > 0
							? coordinatorRules(active.map(({ thing, swarm }) => ({ thing, now: swarm.value })))
							: undefined;
					}),
				],
				again: againAll(
					...readable.map(({ swarm }) => againWhen([swarm], ({ finished }) => finished === undefined)),
				),
			};
		});
	});
});
