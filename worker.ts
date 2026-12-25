import { contribute, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { section } from "@earendil-works/pi-roam/v1/worker";
import {
	againAll,
	againWhen,
	SessionSettings,
	thingHarness,
	thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { SettingsKind, SwarmKind } from "./contract.ts";
import { swarmPlugin } from "./plugin.ts";
import { coordinatorRules } from "./src/prompts.ts";
import { swarmTools } from "./src/tools.ts";

export default defineFacet((host) => {
	contribute(host, swarmPlugin.id("agents"), (self) => {
		const settings = self.registry(SessionSettings);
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
				"pi__things__workspace__open({ thing: swarm }) and, unless the answer says approved, end your turn: a person approves it there. Then start " +
				"gives the arguments to spawn its members with.",
			tools: ({ here }) => swarmTools(here, settings, { auto: () => auto(), waiting: () => waiting() }),
		});
		thingHarness(self, SwarmKind, (things) => {
			const readable = things.flatMap(({ thing, ref }) => {
				const read = withTicks(ref, "read");
				return read === undefined ? [] : [{ thing, swarm: read.swarm }];
			});
			waiting = () =>
				readable
					.filter(({ swarm: { value } }) => !value.approved && value.finished === undefined)
					.map(({ thing }) => thing);
			const active = readable.filter(({ swarm }) => swarm.value.finished === undefined).map(({ thing }) => thing);
			return {
				prompt: [
					section("swarm", ({ conversationId }) => {
						const now = settings.value;
						const main = now?.known && now.main === conversationKey(conversationId);
						return main && active.length > 0 ? coordinatorRules(active) : undefined;
					}),
				],
				again: againAll(
					...readable.map(({ swarm }) => againWhen([swarm], ({ finished }) => finished === undefined)),
				),
			};
		});
	});
});
