import { type Ctx, defineFacet, invalid, type PiRoamPrincipal, sessionOf } from "@earendil-works/pi-roam/v1";
import { ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { COORDINATOR, MAX_NOTES, SwarmKind, SwarmState } from "./contract.ts";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";
import { EMPTY, revise, unfinished } from "./src/plan.ts";
import { approvedText, stoppedText } from "./src/prompts.ts";
import { applyItems, type JudgedTask, judge } from "./src/tasks.ts";

type Call = Ctx<PiRoamPrincipal>;

const State = swarmPlugin.thingValue(SwarmKind, "state", { version: 1, schema: SwarmState, empty: EMPTY });

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** What the swarm's rules refuse, as the refusal of a call. */
function ruled<T>(rule: () => T): T {
	try {
		return rule();
	} catch (error) {
		throw invalid("args", (error as Error).message);
	}
}

export default defineFacet((host) => {
	thingServer(host, SwarmKind, {
		values: [State],
		making: async ({ thing, input }, ctx) => {
			const state = copy(EMPTY);
			ruled(() => revise(state, input));
			await State.start(thing, copy(state), ctx);
		},
		implement: ({ thing, workspace, self }) => {
			const state = State.at(self, thing);
			const runtime = self.registry(ServerRuntime);

			/** Changes the state in one transaction; `change` throws to refuse. */
			const change = async <T>(ctx: Call, rule: (next: SwarmState) => T): Promise<T> => {
				let answer: { value: T } | undefined;
				await state.update((current) => {
					const next = copy(current);
					answer = { value: ruled(() => rule(next)) };
					return copy(next);
				}, ctx);
				return answer!.value;
			};
			const sameRevision = (now: SwarmState, revision: number) => {
				if (now.revision !== revision)
					throw invalid("args", "The plan changed since it was read", { message: messages.message("changed") });
			};
			const control = <T>(ctx: Call, act: (root: Call) => Promise<T>) => runtime.value.host.root(act, ctx);
			const tell = (id: string, text: string, ctx: Call) =>
				control(ctx, async (root) =>
					(await root.get(SessionControl, { session: sessionOf(workspace) })).send(
						{
							text,
							author: { kind: "plugin", plugin: swarmPlugin.name, name: "Swarm" },
							requestId: `${thing}:${id}`,
							whenBusy: "steer",
						},
						root,
					),
				);

			return {
				swarm: () => state.value,
				approve: async ({ revision }, ctx) => {
					await change(ctx, (now) => {
						sameRevision(now, revision);
						if (now.finished !== undefined) throw new Error("This swarm is finished");
						now.approved = true;
					});
					try {
						await tell(`approved:${revision}`, approvedText(thing), ctx);
					} catch (error) {
						// The coordinator heard nothing, so the button must stay.
						await change(ctx, (now) => {
							if (now.revision === revision) now.approved = false;
						});
						throw error;
					}
					return null;
				},
				edit: async ({ revision, plan }, ctx) => {
					await change(ctx, (now) => {
						sameRevision(now, revision);
						revise(now, plan);
					});
					return null;
				},
				stop: async ({ conversations }, ctx) => {
					const revision = await change(ctx, (now) => {
						now.approved = false;
						now.revision += 1;
						return now.revision;
					});
					// The coordinator first: a member's stop is reported to it, and it must know why.
					await tell(`stopped:${revision}`, stoppedText(thing), ctx);
					await control(ctx, async (root) => {
						const session = await root.get(SessionControl, { session: sessionOf(workspace) });
						await Promise.all(conversations.map((conversation) => session.stop({ conversation }, root)));
					});
					return null;
				},
				plan: async (plan, ctx) => {
					await change(ctx, (now) => revise(now, plan));
					return null;
				},
				started: async ({ base, members }, ctx) => {
					await change(ctx, (now) => {
						if (!now.approved) throw new Error("A person must approve the plan first");
						if (base !== undefined) now.base = base;
						now.members = now.members.map((member) => members.find(({ name }) => name === member.name) ?? member);
					});
					return null;
				},
				setTasks: ({ items, by }, ctx) =>
					change(ctx, (now) => {
						if (by !== COORDINATOR)
							for (const { id, status: _, ...rest } of items)
								if (Object.keys(rest).length > 0 || now.tasks.find((task) => task.id === id)?.owner !== by)
									throw new Error(
										`You may only set the status of your own tasks, and ${id} is not one, or more was given`,
									);
						const owners = [COORDINATOR, ...now.members.map(({ name }) => name)];
						now.tasks = applyItems(now.tasks, items, owners, Date.now());
						return copy(now.tasks);
					}),
				note: async ({ text, by }, ctx) => {
					await change(ctx, (now) => {
						now.notes = [...now.notes, { by, at: Date.now(), text }].slice(-MAX_NOTES);
					});
					return null;
				},
				judge: async ({ task, verdict, since, head, failedParts }, ctx) => {
					const judged = await change(ctx, (now): JudgedTask => {
						if (now.integration !== undefined && now.integration.sha === verdict.sha && head === verdict.sha)
							now.integration.verdict = verdict;
						if (task === undefined) return {};
						const atHead = head === undefined || head === verdict.sha;
						return judge(now.tasks, task, verdict, { since, atHead, failedParts }, Date.now());
					});
					// The coordinator's own check answers it; another's wakes it.
					if (judged.notice !== undefined && verdict.by !== COORDINATOR)
						await tell(`judged:${task}:${verdict.sha}:${verdict.at}`, judged.notice, ctx);
					return judged;
				},
				integrated: async (integration, ctx) => {
					await change(ctx, (now) => {
						const verdict = now.integration?.sha === integration.sha ? now.integration.verdict : undefined;
						now.integration = { ...integration, ...(verdict === undefined ? {} : { verdict }) };
					});
					return null;
				},
				cleaned: async ({ paths, branches }, ctx) => {
					await change(ctx, (now) => {
						for (const member of now.members) {
							if (member.path !== undefined && paths.includes(member.path)) {
								delete member.path;
								delete member.folder;
							}
							if (member.branch !== undefined && branches.includes(member.branch)) delete member.branch;
						}
						if (now.integration?.path !== undefined && paths.includes(now.integration.path))
							delete now.integration.path;
					});
					return null;
				},
				finish: async ({ summary }, ctx) => {
					await change(ctx, (now) => {
						const why = unfinished(now);
						if (why !== undefined) throw new Error(why);
						now.finished = summary;
					});
					return null;
				},
			};
		},
	});
});
