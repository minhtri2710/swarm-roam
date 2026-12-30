import {
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	callerKeyOf,
	contribute,
	defineFacet,
	forbidden,
	idOf,
	invalid,
	isChordError,
	type KindName,
	type PiRoamPrincipal,
	reportError,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	Gives,
	ServerRuntime,
	SessionAccess,
	serveRequestTypes,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	COORDINATOR,
	FIRST_SETTINGS,
	PlanCard,
	Settings,
	SettingsKind,
	type SwarmId,
	SwarmKind,
	SwarmState,
	type SwarmStateV1,
	type SwarmStateV2,
	WaitCard,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";
import { FlowValue, flowOf } from "./src/flow.ts";
import { clearKilled, Folders, serveFolders } from "./src/folders.ts";
import { EMPTY, revise, reviseAuto, unfinished } from "./src/plan.ts";
import { checkText, migrated, named, post } from "./src/posts.ts";
import { approvedText, stoppedText, workflowText } from "./src/prompts.ts";
import { ruled } from "./src/ruled.ts";
import { serveRuns } from "./src/runs.ts";
import { applyItems, type JudgedTask, judge } from "./src/tasks.ts";
import { type Stop, serveUnstopped, Unstopped } from "./src/unstopped.ts";
import { type Approval, serveUntold, Untold } from "./src/untold.ts";
import { serveWorkflows, type Told, Workflows } from "./src/workflows.ts";

type Call = Ctx<PiRoamPrincipal>;

const State = swarmPlugin.thingValue(SwarmKind, "state", {
	version: 3,
	schema: SwarmState,
	empty: EMPTY,
	migrate: (old, from) => (from === 1 ? migrated(old as SwarmStateV1) : (old as SwarmStateV2)),
});

const SettingsValue = swarmPlugin.thingValue(SettingsKind, "choices", {
	version: 1,
	schema: Settings,
	empty: FIRST_SETTINGS,
});

const WHOLE_UNCHECKED = ". The merged commit as a whole still needs its own check, without a task";
const ALONE = "Approved without a person, as the settings say";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** The state for a holder from before version 4, which knows no `level`. */
const withoutLevels = (now: SwarmState): SwarmStateV2 => ({
	...now,
	members: now.members.map(({ level: _, ...member }) => member),
});
const ARGS = { args: <T>(old: T) => old };
/** A start from before version 4 can't say which plan it read, so it is refused. */
const UNKNOWN = -1;
const PLANNING = {
	edit: ARGS,
	plan: ARGS,
	started: { args: <T extends object>(old: T) => ({ ...old, revision: UNKNOWN }) },
};

/** The things of `kind` in `workspace` and from above, nearest last. */
async function shown(workspace: WorkspaceId, kind: KindName, root: Call) {
	const { list } = await root.get(ThingsList, { workspace, kind, from: "" });
	return (await until(list, () => true, root)).rows.filter(({ hidden }) => !hidden);
}

/** Whether a plan needs no person: the setting in effect says so, and no other swarm than `thing` waits for one. */
async function startsAlone(workspace: WorkspaceId, thing: SwarmId, root: Call): Promise<boolean> {
	const settings = (await shown(workspace, SettingsKind.name, root)).at(-1);
	if (settings === undefined) return false;
	const setting = await root.get(SettingsKind.contract, { workspace, thing: idOf(SettingsKind, settings)! });
	if (!withTicks(setting, "read")?.settings.value.auto) return false;
	for (const row of await shown(workspace, SwarmKind.name, root)) {
		if (row.thing === thing) continue;
		const other = await root.get(SwarmKind.contract, { workspace, thing: idOf(SwarmKind, row)! });
		const now = withTicks(other, "read")?.swarm.value;
		if (now === undefined || (!now.approved && now.finished === undefined)) return false;
	}
	return true;
}

/** Tells the coordinator of `thing`; a repeat of `id` is dropped. */
const send = async (workspace: WorkspaceId, thing: SwarmId, id: string, text: string, root: Call) =>
	(await root.get(SessionControl, { session: sessionOf(workspace) })).send(
		{
			text,
			author: { kind: "plugin", plugin: swarmPlugin.name, name: "Swarm" },
			requestId: `${thing}:${id}`,
			whenBusy: "steer",
		},
		root,
	);

/** Refuses a person who may not write to the session's agent: an approval sets it to work. */
async function maySend(workspace: WorkspaceId, ctx: Call): Promise<string> {
	const { principal } = ctx;
	if (principal?.kind !== "person") throw forbidden("Only a person approves");
	const access = await ctx.get(SessionAccess, { session: sessionOf(workspace), callerKey: callerKey(principal) });
	const answer = await until(access.answer, (now) => now !== undefined, ctx);
	if (answer?.ticks.includes("send") !== true)
		throw forbidden("You may not write to this session's agent", { message: messages.message("mayNotSend") });
	return principal.name;
}

/** Carries out stop `id`: tells the coordinator, then stops the members, unless a person approved again meanwhile. */
async function stopMembers(id: string, stop: Stop, thing: SwarmId, now: SwarmState, root: Call): Promise<void> {
	const { workspace, revision } = stop;
	// The coordinator first: a member's stop is reported to it, and it must know why.
	const told = await Promise.allSettled([send(workspace, thing, `stopped:${revision}`, stoppedText(thing), root)]);
	const session = await root.get(SessionControl, { session: sessionOf(workspace) });
	const agent = idOf(AgentKind, (await shown(workspace, AgentKind.name, root)).at(-1)!)!;
	const { subagents } = withTicks(await root.get(AgentKind.contract, { workspace, thing: agent }), "read")!;
	const { rows } = await until(subagents, () => true, root);
	// An approval drops it.
	if ((await root.get(Unstopped, {})).stops.value[id] === undefined) return;
	const stopped = await Promise.allSettled(
		rows
			.filter(({ name }) => now.members.some((member) => member.started && member.name === name))
			.map(({ conversation }) => session.stop({ conversation }, root)),
	);
	for (const each of [...told, ...stopped]) if (each.status === "rejected") throw each.reason;
}

/** Swarm `swarm` as it is now; undefined: it was removed. */
async function stateOf(workspace: WorkspaceId, swarm: string, root: Call) {
	const rowsOf = async () => {
		const { list } = await root.get(ThingsList, { workspace, kind: SwarmKind.name, from: "" });
		return (await until(list, () => true, root)).rows;
	};
	const rows = await rowsOf().catch((error) => {
		// Its session was removed.
		if (isChordError(error, "forbidden")) return [];
		throw error;
	});
	const row = rows.find(({ thing }) => thing === swarm);
	if (row === undefined) return undefined;
	const thing = idOf(SwarmKind, row)!;
	const held = await root.get(SwarmKind.contract, { workspace, thing });
	const { swarm: state, flow } = withTicks(held, "read")!;
	return { thing, now: state.value, notices: flow.value.notices };
}

/** Tells an approval that a server left untold when it stopped, unless it was never saved or no longer stands. */
async function tellLeft(id: string, { swarm, workspace, revision }: Approval, root: Call): Promise<void> {
	const found = await stateOf(workspace, swarm, root);
	if (found !== undefined) {
		const { thing, now } = found;
		// Read after the state: an approval saved meanwhile has put its own entry in place of this one, and tells it.
		const there = (await root.get(Untold, {})).approvals.value[id] !== undefined;
		if (there && now.approved && now.revision === revision && now.finished === undefined)
			await send(workspace, thing, id, approvedText(now), root);
	}
	await (await root.get(Untold, {})).drop({ id }, root);
}

/** Carries out a stop that a server left when it stopped, unless it was never saved or a person approved since. */
async function stopLeft(id: string, stop: Stop, root: Call): Promise<void> {
	const found = await stateOf(stop.workspace, stop.swarm, root);
	if (found !== undefined) {
		const { thing, now } = found;
		// A changed plan has a higher revision, and approves nothing.
		if (!now.approved && now.revision >= stop.revision && now.finished === undefined)
			await stopMembers(id, stop, thing, now, root);
	}
	await (await root.get(Unstopped, {})).drop({ id }, root);
}

/** Tells a decision on a change that a server left untold when it stopped, unless it was never saved. */
async function tellDecision(id: string, { swarm, workspace, workflow }: Told, root: Call): Promise<void> {
	const store = await root.get(Workflows, {});
	const found = await stateOf(workspace, swarm, root);
	const decided = store.workflows.value.find(
		(one) => one.name === workflow?.name && one.version === workflow.version && one.decidedBy !== undefined,
	);
	const text =
		decided === undefined
			? found?.notices.find((one) => one.id === id)?.text
			: workflowText({ ...decided, accept: decided.status !== "declined" });
	if (found !== undefined && text !== undefined && found.now.finished === undefined)
		await send(workspace, found.thing, id, text, root);
	await store.told({ id }, root);
}

export default defineFacet((host, facet) => {
	serveRequestTypes(facet, [PlanCard, WaitCard]);
	serveUntold(host);
	serveUnstopped(host);
	serveWorkflows(host);
	serveRuns(host);
	serveFolders(host);
	contribute(host, swarmPlugin.id("clear-killed"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const keep = self.registry(MachineConnections);
		self.onLive((live) => runtime.value.host.root((root) => clearKilled(root, () => keep.value, live), live));
	});
	contribute(host, swarmPlugin.id("tell-left"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.onLive(async (live) => {
			await runtime.value.host.root(async (root) => {
				const left = Object.entries((await root.get(Untold, {})).approvals.value);
				const stops = Object.entries((await root.get(Unstopped, {})).stops.value);
				const decisions = Object.entries((await root.get(Workflows, {})).telling.value);
				await Promise.all([
					...left.map(([id, approval]) =>
						tellLeft(id, approval, root).catch((error) => {
							// It stays there for the next start.
							if (live.abortSignal?.aborted !== true)
								reportError("swarm: telling an approval left by a stopped server", error, live);
						}),
					),
					...stops.map(([id, stop]) =>
						stopLeft(id, stop, root).catch((error) => {
							if (live.abortSignal?.aborted !== true)
								reportError("swarm: carrying out a stop left by a stopped server", error, live);
						}),
					),
					...decisions.map(([id, decision]) =>
						tellDecision(id, decision, root).catch((error) => {
							if (live.abortSignal?.aborted !== true)
								reportError("swarm: telling a decision left by a stopped server", error, live);
						}),
					),
				]);
			}, live);
		});
	});
	/** The swarms whose coordinator started members on the approval they have. */
	const startedOn = new Set<SwarmId>();
	/** The approvals being saved, by swarm: the next waits, so that only the one that is saved has an entry. */
	const saving = new Map<SwarmId, Promise<unknown>>();
	thingServer(host, SwarmKind, {
		values: [State, FlowValue],
		accepts: {
			1: {
				state: {
					swarm: (now) => ({
						...withoutLevels(now),
						notes: now.notes.map(({ by, at, text }) => ({ by, at, text })),
					}),
				},
				methods: PLANNING,
			},
			2: { state: { swarm: withoutLevels }, methods: PLANNING },
			3: { state: { swarm: withoutLevels }, methods: { ...PLANNING, planAuto: ARGS } },
			// Version 5 only added members.
			4: {},
		},
		making: async ({ thing, workspace, input }, ctx) => {
			const state = copy(EMPTY);
			ruled(() => revise(state, input));
			// Decided before it is there: of plans made together, none sees another that seems to wait.
			if (await startsAlone(workspace, thing, ctx)) {
				state.approved = true;
				post(state, COORDINATOR, [], ALONE);
			}
			await State.start(thing, copy(state), ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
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
			const unfinishedOnly = (now: SwarmState) => {
				if (now.finished !== undefined) throw new Error("This swarm is finished");
			};
			const control = <T>(ctx: Context, act: (root: Call) => Promise<T>) => runtime.value.host.root(act, ctx);
			const tell = (id: string, text: string, ctx: Context) =>
				control(ctx, (root) => send(workspace, thing, id, text, root));
			const untold = self.get(Untold, {});
			const unstopped = self.get(Unstopped, {});
			const given = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) }).answers;
			/** Refuses a swarm that lives above the session it is seen from: that session's agent has no part in it. */
			const livesHere = async (ctx: Call) => {
				if ((await until(given, () => true, ctx))[thing]?.depth !== 0)
					throw invalid("args", "This swarm is in no session here", { message: messages.message("noSession") });
			};

			const flow = flowOf({
				...{ self, thing, workspace },
				swarm: () => state.value.value,
				mayDecideHere: async (ctx) => {
					await livesHere(ctx);
					return maySend(workspace, ctx);
				},
				tell: (id, text) => tell(id, text, BACKGROUND_CONTEXT),
			});

			const folders = self.get(Folders, {});
			return {
				...flow.members,
				holds: async (folder, ctx) => {
					await folders.put({ swarm: thing, workspace, folder }, ctx);
					return null;
				},
				letsGo: async ({ id }, ctx) => {
					if (folders.folders.value[id]?.swarm === thing) await folders.drop({ id }, ctx);
					return null;
				},
				swarm: () => state.value,
				approve: async ({ revision }, ctx) => {
					await livesHere(ctx);
					await maySend(workspace, ctx);
					// An id per approval: one given again after it was taken back is no repeat.
					const id = `approved:${uuidv7()}`;
					const drop = () => control(BACKGROUND_CONTEXT, (root) => untold.drop({ id }, root));
					let over: [string, Stop][] = [];
					let text = "";
					const waits = (now: SwarmState) => {
						sameRevision(now, revision);
						unfinishedOnly(now);
						return !now.approved;
					};
					const save = async () => {
						// Before the entry: a press that approves nothing must leave none.
						if (!ruled(() => waits(state.value.value))) return false;
						await untold.put({ id, approval: { swarm: thing, workspace, revision } }, ctx);
						// Before the plan is approved: what was approved under another one must not count under it.
						await flow.stop(ctx).catch(async (error) => {
							await drop();
							throw error;
						});
						const saved = await change(ctx, (now) => {
							if (!waits(now)) return false;
							text = approvedText(now);
							now.approved = true;
							startedOn.delete(thing);
							return true;
						}).catch(async (error) => {
							await drop();
							throw error;
						});
						if (!saved) await drop();
						else {
							// The stops saved before it: they must stop nobody who works on this approval.
							over = Object.entries(unstopped.stops.value).filter(
								([, stop]) => stop.swarm === thing && stop.revision <= revision,
							);
							for (const [left] of over) await unstopped.drop({ id: left }, ctx);
						}
						return saved;
					};
					const mine = (saving.get(thing) ?? Promise.resolve()).catch(() => {}).then(save);
					saving.set(thing, mine);
					try {
						if (!(await mine)) return null;
					} finally {
						if (saving.get(thing) === mine) saving.delete(thing);
					}
					try {
						// Not on the caller's context: one who leaves meanwhile can't tell whether it was heard.
						const told = () => tell(id, text, BACKGROUND_CONTEXT);
						await told().catch((error) => {
							// Nor does a link that dropped tell. Sent again, a message that was heard is dropped as a repeat.
							if (isChordError(error) && error.code === "unavailable") return told();
							throw error;
						});
					} catch (error) {
						// The coordinator heard nothing, so the button must stay. Unless it started members, having read the
						// approval: they need Stop.
						const stands = await control(BACKGROUND_CONTEXT, async (root) => {
							// Before the approval is taken back: its stops count again.
							if (!startedOn.has(thing))
								for (const [left, stop] of over) await unstopped.put({ id: left, stop }, root);
							return change(root, (now) => {
								if (now.revision !== revision) return false;
								now.approved = startedOn.has(thing);
								return now.approved;
							});
						});
						if (!stands) {
							await drop();
							throw error;
						}
					}
					await drop();
					return null;
				},
				edit: async ({ revision, plan }, ctx) => {
					await change(ctx, (now) => {
						sameRevision(now, revision);
						revise(now, plan);
					});
					return null;
				},
				stop: async (_args, ctx) => {
					await livesHere(ctx);
					const id = uuidv7();
					// Once the approval is gone the members stop, also when the person has left or the coordinator isn't reached.
					await control(BACKGROUND_CONTEXT, async (root) => {
						const save = async (): Promise<SwarmState> => {
							const before = state.value.value;
							ruled(() => unfinishedOnly(before));
							const revision = before.revision + 1;
							await unstopped.put({ id, stop: { swarm: thing, workspace, revision } }, root);
							// Before the stop is saved: a server that ends in between must leave no approval that counts.
							await flow.stop(root);
							const saved = await change(root, (now) => {
								unfinishedOnly(now);
								if (now.revision !== before.revision) return undefined;
								now.approved = false;
								now.revision = revision;
								return now;
							});
							// The plan changed meanwhile: the entry must name the revision that is saved.
							return saved ?? save();
						};
						const stopped = await save().catch(async (error) => {
							await unstopped.drop({ id }, root);
							throw error;
						});
						// One that fails keeps its entry for the next start.
						const { revision } = stopped;
						await stopMembers(id, { swarm: thing, workspace, revision }, thing, stopped, root);
						await unstopped.drop({ id }, root);
					});
					return null;
				},
				plan: async (plan, ctx) => {
					await change(ctx, (now) => revise(now, plan));
					return null;
				},
				planAuto: async (plan, ctx) => {
					const alone = await control(ctx, (root) => startsAlone(workspace, thing, root));
					// As when a person approves the changed plan.
					if (alone) await flow.stop(ctx);
					await change(ctx, (now) => {
						(alone ? reviseAuto : revise)(now, plan);
						if (now.approved) post(now, COORDINATOR, [], ALONE);
					});
					return null;
				},
				started: async ({ revision, base, members }, ctx) => {
					await change(ctx, (now) => {
						unfinishedOnly(now);
						if (revision === UNKNOWN)
							throw new Error(
								"Swarm was updated and this session still runs the version before: call start again once it runs the new one",
							);
						// The approval there now may be of another plan than the one these members were read from.
						sameRevision(now, revision);
						if (!now.approved) throw new Error("A person must approve the plan first");
						startedOn.add(thing);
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
						unfinishedOnly(now);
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
						unfinishedOnly(now);
						const merged =
							now.integration !== undefined && now.integration.sha === verdict.sha && head === verdict.sha;
						// A task's pass says nothing of the rest; its fail does.
						if (merged && (task === undefined || !verdict.pass)) now.integration!.verdict = verdict;
						const whole = merged && !now.integration!.verdict?.pass && verdict.pass ? WHOLE_UNCHECKED : "";
						const owner = now.tasks.find(({ id }) => id === task)?.owner ?? COORDINATOR;
						post(
							now,
							verdict.by,
							[owner],
							checkText(task ?? (merged ? "the merged commit" : "a commit"), verdict) + whole,
						);
						if (task === undefined) return {};
						// The state's commit too: one merged first while the check ran, or since `head` was read, is only there.
						const atHead = [head, now.integration?.sha].every((sha) => sha === undefined || sha === verdict.sha);
						return judge(now.tasks, task, verdict, { since, atHead, failedParts }, Date.now());
					});
					// The coordinator's own check answers it; another's wakes it.
					if (judged.notice !== undefined && verdict.by !== COORDINATOR)
						await tell(`judged:${task}:${verdict.sha}:${verdict.at}`, judged.notice, ctx);
					return judged;
				},
				integrated: async (integration, ctx) => {
					await change(ctx, (now) => {
						unfinishedOnly(now);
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
						unfinishedOnly(now);
						const why = unfinished(now);
						if (why !== undefined) throw new Error(why);
						const open = flow.openChanges();
						if (open.length > 0) throw new Error(`These changes are still open: ${open.join(", ")}`);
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
