import {
	type Ctx,
	defineFacet,
	idOf,
	invalid,
	type KindName,
	type PiRoamPrincipal,
	sessionOf,
	ThingsList,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	COORDINATOR,
	FIRST_SETTINGS,
	Settings,
	SettingsKind,
	SwarmKind,
	SwarmState,
	type SwarmStateV1,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";
import { EMPTY, revise, reviseAuto, unfinished } from "./src/plan.ts";
import { checkText, migrated, named, post } from "./src/posts.ts";
import { approvedText, stoppedText } from "./src/prompts.ts";
import { applyItems, type JudgedTask, judge } from "./src/tasks.ts";

type Call = Ctx<PiRoamPrincipal>;

const State = swarmPlugin.thingValue(SwarmKind, "state", {
	version: 2,
	schema: SwarmState,
	empty: EMPTY,
	migrate: (old) => migrated(old as SwarmStateV1),
});

const SettingsValue = swarmPlugin.thingValue(SettingsKind, "choices", {
	version: 1,
	schema: Settings,
	empty: FIRST_SETTINGS,
});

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
		accepts: {
			1: { state: { swarm: (now) => ({ ...now, notes: now.notes.map(({ by, at, text }) => ({ by, at, text })) }) } },
		},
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
			/** Whether a plan needs no person: the setting in effect here says so, and no other swarm here waits for one. */
			const startsAlone = (ctx: Call) =>
				control(ctx, async (root) => {
					const shown = async (kind: KindName) => {
						const { list } = await root.get(ThingsList, { workspace, kind, from: "" });
						return (await until(list, () => true, root)).rows.filter(({ hidden }) => !hidden);
					};
					const settings = (await shown(SettingsKind.name)).at(-1);
					if (settings === undefined) return false;
					const setting = await root.get(SettingsKind.contract, {
						workspace,
						thing: idOf(SettingsKind, settings)!,
					});
					if (!withTicks(setting, "read")?.settings.value.auto) return false;
					for (const row of await shown(SwarmKind.name)) {
						if (row.thing === thing) continue;
						const other = await root.get(SwarmKind.contract, { workspace, thing: idOf(SwarmKind, row)! });
						const now = withTicks(other, "read")?.swarm.value;
						if (now === undefined || (!now.approved && now.finished === undefined)) return false;
					}
					return true;
				});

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
				planAuto: async (plan, ctx) => {
					const alone = await startsAlone(ctx);
					await change(ctx, (now) => {
						(alone ? reviseAuto : revise)(now, plan);
						if (now.approved) post(now, COORDINATOR, [], "Approved without a person, as the settings say");
					});
					return null;
				},
				started: async ({ base, members }, ctx) => {
					await change(ctx, (now) => {
						if (!now.approved) throw new Error("A person must approve the plan first");
						if (base !== undefined) now.base = base;
						// A repeated start sends members that started before: they have their brief.
						for (const { name, brief, started } of now.members)
							if (!started && members.some((member) => member.name === name))
								post(now, COORDINATOR, [name], brief);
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
						post(now, by, named(now.members, text), text);
					});
					return null;
				},
				judge: async ({ task, verdict, since, head, failedParts }, ctx) => {
					const judged = await change(ctx, (now): JudgedTask => {
						const merged =
							now.integration !== undefined && now.integration.sha === verdict.sha && head === verdict.sha;
						if (merged) now.integration!.verdict = verdict;
						const owner = now.tasks.find(({ id }) => id === task)?.owner ?? COORDINATOR;
						post(
							now,
							verdict.by,
							[owner],
							checkText(task ?? (merged ? "the merged commit" : "a commit"), verdict),
						);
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
						const known = now.integration?.sha === integration.sha;
						const verdict = known ? now.integration?.verdict : undefined;
						if (!known)
							post(now, COORDINATOR, [], `Merged into ${integration.branch} at ${integration.sha.slice(0, 7)}`);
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
						post(now, COORDINATOR, [], `Finished: ${summary}`);
					});
					return null;
				},
			};
		},
	});
	thingServer(host, SettingsKind, {
		values: [SettingsValue],
		implement: ({ thing, self }) => {
			const stored = SettingsValue.at(self, thing);
			return {
				settings: () => stored.value,
				set: async (next, ctx) => {
					await stored.update(() => next, ctx);
					return null;
				},
			};
		},
	});
});
