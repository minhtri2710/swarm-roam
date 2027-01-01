import {
	arr,
	bool,
	type Context,
	described,
	invalid,
	isChordError,
	obj,
	oneOf,
	opt,
	type Reference,
	type RegistryValue,
	type SessionId,
	type Static,
	str,
	type Workspace,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, conversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { chord, LiveDoc, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	makeAsAgents,
	type SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	COORDINATOR,
	type Level,
	type Member,
	type Plan,
	PlanMember,
	type SwarmId,
	SwarmKind,
	SwarmState,
	Task,
	TaskItem,
	Verdict,
} from "../contract.ts";
import type { PlanCards } from "./cards.ts";
import { Repo, shortId } from "./git.ts";
import { levelModel, unused } from "./levels.ts";
import { memberTask } from "./prompts.ts";
import { agentShell } from "./shell.ts";
import { stageTools } from "./stages.ts";

type Settings = RegistryValue<SessionSettings | undefined | null>;

const Swarm = described(str<SwarmId>(), "The swarm's id, from plan");
const NOTES_READ = 30;

const open = (swarm: SwarmId, context: Context) =>
	chord(async (ctx) => (await getThingWith(SwarmKind, swarm, "read", ctx)).swarm.value, context);

/** Calls the swarm as the session's agents. */
type Work = Awaited<ReturnType<typeof workOf>>;
const workOf = (swarm: SwarmId, ctx: Parameters<typeof getThingWith>[3]) => getThingWith(SwarmKind, swarm, "work", ctx);
const work = <T>(
	swarm: SwarmId,
	context: Context,
	act: (work: Work, ctx: Parameters<typeof getThingWith>[3]) => Promise<T>,
) => chord(async (ctx) => act(await workOf(swarm, ctx), ctx), context);

async function repoOf(api: ToolExecutionApi, context: Context): Promise<Repo> {
	if (api.env === undefined) throw invalid("args", "You work in no folder, so there is no git repository");
	return Repo.at(api.env, context);
}

/** One after another: two calls making or merging worktrees at once would undo each other's. */
function oneAtATime() {
	let last: Promise<unknown> = Promise.resolve();
	return <T>(act: () => Promise<T>): Promise<T> => {
		const next = last.then(act, act);
		last = next.catch(() => {});
		return next;
	};
}
const inTurn = oneAtATime();

/** `auto`: whether plans need no person. `waiting`: the session's swarms that wait for one. `cards`: how one is asked. */
type Approval = {
	readonly auto: () => boolean;
	readonly waiting: () => readonly string[];
	readonly cards: PlanCards;
};

export function swarmTools(
	here: Reference<typeof Workspace>,
	settings: Settings,
	approval: Approval,
	session: () => SessionId,
	machineOf: Parameters<typeof stageTools>[2],
) {
	/** The session's subagents by name, those not archived. */
	const subagents = () => {
		const now = settings.value;
		if (!now?.known) throw invalid("args", "This worker has no session's settings yet: try again");
		const names = new Map<string, ConversationKey>();
		for (const [key, { name, archived }] of now.conversations) if (name && !archived) names.set(name, key);
		return { main: now.main, names };
	};
	const callerOf = (api: ToolExecutionApi) => {
		const key = conversationKey(api.conversationId);
		const { main, names } = subagents();
		if (key === main) return COORDINATOR;
		return [...names].find(([, conversation]) => conversation === key)?.[0] ?? "another agent";
	};

	return [
		defineTool({
			name: "plan",
			scope: "main",
			description:
				"Plans a swarm (or, with `swarm`, replaces its plan; members already started must stay as they are). Answers " +
				"{ swarm, approved }. Next show it with pi__things__workspace__open({ thing: swarm }) and add tasks. approved: true " +
				"(a person let swarms start by themselves): go on with start. Else end your turn: only a person can approve it, " +
				"and nothing starts before.",
			parameters: obj({
				swarm: opt(Swarm),
				goal: described(str({ min: 1, max: 4_000 }), "What the swarm is for, and how one sees it is reached"),
				members: described(
					arr(PlanMember, { min: 1, max: 16 }),
					"Each with a name (lowercase, -) and a brief: a problem it owns, not a recipe, in four parts: PROBLEM, OWNS (files " +
						"or area), MUST NOT TOUCH, DONE MEANS (a check one can see). worktree: true for one that edits files in a git " +
						"repository: its own checkout and branch, from the last commit (uncommitted changes are not in it); else it " +
						"shares your folder. verifier: true for at least one, that edits nothing and checks the others' commits; best " +
						"on another model than theirs. level: easy, medium or hard, a model a person set for such work, picked when " +
						"the member starts; model, when given, goes before it. Without either, or when the level has none: yours",
				),
			}),
			structuredOutputSchema: obj({ swarm: str(), approved: bool() }),
			execute: async ({ swarm, goal, members }, api, context) => {
				const plan: Static<typeof Plan> = { goal, members };
				const planned = async (id: SwarmId) => {
					const now = await open(id, context);
					if (!now.approved) await approval.cards.raise(id, now, api, context);
					return answered({ swarm: id as string, approved: now.approved });
				};
				if (swarm !== undefined) {
					// Another swarm that waits for a person, a stopped one too, is not gone around. A new one is approved as it
					// is made, by the server.
					const auto = approval.auto() && approval.waiting().every((other) => other === swarm);
					await work(swarm, context, (to, ctx) => (auto ? to.planAuto(plan, ctx) : to.plan(plan, ctx)));
					return planned(swarm);
				}
				const name = goal.length > 60 ? `${goal.slice(0, 59)}…` : goal;
				const made = await chord(
					(ctx) => makeAsAgents(here, undefined, SwarmKind, { name, input: plan }, ctx),
					context,
				);
				return planned(made);
			},
		}),
		defineTool({
			name: "start",
			scope: "main",
			description:
				"Prepares the approved plan's members (their worktrees and branches) and answers `spawns`: the arguments of one " +
				"pi__subagents__tools__spawn call each, which you make. Only for members with no subagent, so it is safe to call " +
				"again. Refused when the plan changed meanwhile: once it is approved, call it again. note: a level that gave no model.",
			parameters: obj({ swarm: Swarm }),
			structuredOutputSchema: obj({
				spawns: arr(
					obj({ name: str(), task: str(), model: opt(ModelChoice), location: opt(obj({ folder: str() })) }),
				),
				note: opt(str()),
			}),
			execute: ({ swarm }, api, context) =>
				inTurn(async () => {
					const { names } = subagents();
					const state = await open(swarm, context);
					if (!state.approved) throw invalid("args", "A person must approve the plan on the board first");
					const taken = state.members.find(({ name, started }) => !started && names.has(name));
					if (taken !== undefined)
						throw invalid("args", `A subagent is named ${taken.name} already: archive it or rename the member`);
					const missing = state.members.filter(({ name }) => !names.has(name));
					const named = new Set(missing.flatMap(({ model, level }) => (model || !level ? [] : [level])));
					const levels = new Map<Level, ModelChoice | null>(
						await Promise.all(
							[...named].map(async (level) => [level, await levelModel(level, api, context)] as const),
						),
					);
					const trees = missing.some(({ worktree }) => worktree);
					const repo = trees ? await repoOf(api, context) : undefined;
					const base = state.base ?? (await repo?.commit("HEAD"));
					const ready: Member[] = [];
					const made: { path: string; branch: string; newBranch: boolean; tip: string }[] = [];
					let saving = false;
					try {
						for (const member of missing) {
							if (!member.worktree) {
								ready.push({ ...member, started: true });
								continue;
							}
							const branch = `swarm/${shortId(swarm)}/${member.name}`;
							const from = state.integration?.sha ?? base!;
							const { path, created, newBranch, tip } = await repo!.worktree(
								shortId(swarm),
								member.name,
								branch,
								from,
							);
							if (created) made.push({ path, branch, newBranch, tip });
							ready.push({
								...member,
								started: true,
								branch,
								path,
								folder: `${path}/${repo!.prefix}`.replace(/\/$/, ""),
							});
						}
						const started = {
							revision: state.revision,
							...(base === undefined ? {} : { base }),
							members: ready,
						};
						saving = true;
						await work(swarm, context, (to, ctx) => to.started(started, ctx));
					} catch (error) {
						// Nobody was started, and the plan there now may have no such member. What someone worked in since stays.
						if (!saving || (isChordError(error) && error.code === "invalid"))
							for (const { path, branch, newBranch, tip } of made)
								if (
									(await repo!.branch(branch)) === tip &&
									(await repo!.remove(path)) === undefined &&
									newBranch
								)
									await repo!.deleteMerged(branch, state.integration?.branch);
						throw error;
					}
					const without = [...levels].flatMap(([level, model]) => {
						const names = ready
							.filter((member) => !member.model && member.level === level)
							.map(({ name }) => name);
						return model === null ? [unused(level, `${names.join(", ")} run on yours`)] : [];
					});
					return answered({
						...(without.length === 0 ? {} : { note: without.join(" ") }),
						spawns: ready.map((member) => {
							const model = member.model ?? (member.level && levels.get(member.level));
							return {
								name: member.name,
								task: memberTask(swarm, state.goal, member),
								...(model && { model }),
								...(member.folder === undefined ? {} : { location: { folder: member.folder } }),
							};
						}),
					});
				}),
		}),
		defineTool({
			name: "read",
			description: `Reads the swarm: its plan, members, tasks with their last check, the merged branch and the last ${NOTES_READ} notes.`,
			parameters: obj({ swarm: Swarm }),
			structuredOutputSchema: SwarmState,
			replay: "safe",
			execute: async ({ swarm }, _api, context) => {
				const state = await open(swarm, context);
				return answered({ ...state, notes: state.notes.slice(-NOTES_READ) });
			},
		}),
		defineTool({
			name: "tasks",
			description:
				"Adds tasks or changes the given fields of known ones, all or none; answers every task. The coordinator changes " +
				"all; a member only the status of its own. A new task needs title and owner (a member, or coordinator). after: " +
				'tasks that must be done first ([]: none). parent: the task it is a part of ("": none). A task with parts is ' +
				"done only once they are and a check of the merged whole passed.",
			parameters: obj({ swarm: Swarm, items: arr(TaskItem, { min: 1, max: 50 }) }),
			structuredOutputSchema: arr(Task),
			execute: async ({ swarm, items }, api, context) => {
				const by = callerOf(api);
				return answered(await work(swarm, context, (to, ctx) => to.setTasks({ items, by }, ctx)));
			},
		}),
		defineTool({
			name: "note",
			description:
				"Posts a note on the board for every member and the person. Name whom it is for with @: @ann, @coordinator. " +
				"It wakes nobody: use a subagent send for that. Starts, checks, merges and the finish are posted by themselves.",
			parameters: obj({ swarm: Swarm, text: str({ min: 1, max: 4_000 }) }),
			structuredOutputSchema: obj({ noted: bool() }),
			execute: async ({ swarm, text }, api, context) => {
				const by = callerOf(api);
				await work(swarm, context, (to, ctx) => to.note({ text, by }, ctx));
				return answered({ noted: true });
			},
		}),
		defineTool({
			name: "integrate",
			scope: "main",
			description:
				"Merges members' branches (all with a branch unless `members` names some) into the swarm's own branch, in a worktree " +
				"of its own: all of them, or on a conflict none. Answers the branch and its commit, and which members have " +
				"uncommitted work that is not in it. The merged commit then needs a check.",
			parameters: obj({ swarm: Swarm, members: opt(arr(str(), { min: 1, max: 16 })) }),
			structuredOutputSchema: obj({ branch: str(), commit: str(), merged: arr(str()), uncommitted: arr(str()) }),
			execute: ({ swarm, members }, api, context) =>
				inTurn(async () => {
					const state = await open(swarm, context);
					const branched = state.members.filter(({ branch }) => branch !== undefined);
					const stray = members?.find((name) => !branched.some((member) => member.name === name));
					if (stray !== undefined) throw invalid("args", `${stray} has no branch`);
					const chosen = branched.filter(({ name }) => members === undefined || members.includes(name));
					if (chosen.length === 0 || state.base === undefined)
						throw invalid("args", "No member has a branch to merge");
					const repo = await repoOf(api, context);
					const branch = `swarm/${shortId(swarm)}/integration`;
					const { path, sha } = await repo.integrate(
						shortId(swarm),
						branch,
						state.base,
						chosen.map((member) => member.branch!),
					);
					await work(swarm, context, (to, ctx) => to.integrated({ branch, path, sha }, ctx));
					const uncommitted: string[] = [];
					for (const { name, path: at } of chosen)
						if (at !== undefined && (await repo.uncommitted(at))) uncommitted.push(name);
					return answered({ branch, commit: sha, merged: chosen.map(({ name }) => name), uncommitted });
				}),
		}),
		defineTool({
			name: "check",
			description:
				"Checks a commit and records the result, on `task` when given. Runs `commands` itself, in order, with your bash tool in a clean " +
				"checkout of the commit (node_modules copied in, ten minutes each; they must not change the checkout). A command the Heavy lane holds back from bash waits for its turn there, " +
				"however long that takes: give a script that calls it no timeout. Without bash, or when it is blocked, it refuses and records nothing. A pass " +
				"needs commands and is recorded as a fail when one doesn't exit 0; a fail may stand on its summary alone. Answers " +
				"the result, unproven (why a pass doesn't yet prove a task with parts) and what the coordinator was told.",
			parameters: obj({
				swarm: Swarm,
				task: opt(described(str(), "The task the check is about; left out, a pass is one of the whole")),
				commit: opt(described(str(), "A commit or branch; left out, the swarm's merged branch")),
				verdict: described(oneOf("pass", "fail"), "Your judgement"),
				summary: described(str({ min: 1, max: 2_000 }), "What you checked and found"),
				commands: opt(arr(str({ min: 1, max: 2_000 }), { max: 8 })),
				failedParts: opt(
					described(arr(str()), "With a fail of a task with parts: the faulty parts, sent back once"),
				),
			}),
			structuredOutputSchema: obj({ result: Verdict, unproven: opt(str()), notice: opt(str()) }),
			execute: async ({ swarm, task, commit, verdict, summary, commands = [], failedParts }, api, context) => {
				if (verdict === "pass" && commands.length === 0) throw invalid("args", "A pass needs commands to run");
				if (failedParts !== undefined && (verdict === "pass" || task === undefined))
					throw invalid("args", "failedParts goes with a fail of a task");
				const by = callerOf(api);
				const state = await open(swarm, context);
				if (task !== undefined && !state.tasks.some(({ id }) => id === task))
					throw invalid("args", `No task ${task}`);
				const target = commit ?? state.integration?.branch;
				if (target === undefined) throw invalid("args", "Nothing is merged yet: name the commit");
				const repo = await repoOf(api, context);
				const sha = await repo.commit(target);
				const since = Date.now();
				const failed =
					commands.length === 0
						? undefined
						: await repo.check(shortId(swarm), sha, commands, agentShell(api, context));
				const head = state.integration && (await repo.branch(state.integration.branch));
				const pass = verdict === "pass" && failed === undefined;
				const result: Verdict = {
					sha,
					pass,
					by,
					at: Date.now(),
					// A pass that failed keeps only what the command said: its summary claims success.
					...(verdict === "pass" && !pass ? {} : { summary }),
					...failed,
				};
				const judged = await work(swarm, context, (to, ctx) =>
					to.judge(
						{
							verdict: result,
							since,
							...(task === undefined ? {} : { task }),
							...(head === undefined ? {} : { head }),
							...(failedParts === undefined ? {} : { failedParts }),
						},
						ctx,
					),
				);
				return answered({ result, ...judged });
			},
		}),
		defineTool({
			name: "finish",
			scope: "main",
			description:
				"Ends the swarm: every task must be done and, when members had branches, the merged commit checked and passed without a task. Then " +
				"tell the person which branch holds the result, stop the members and call cleanup.",
			parameters: obj({
				swarm: Swarm,
				summary: described(str({ min: 1, max: 4_000 }), "The result, for the person"),
			}),
			structuredOutputSchema: obj({ finished: bool() }),
			execute: async ({ swarm, summary }, _api, context) => {
				await work(swarm, context, (to, ctx) => to.finish({ summary }, ctx));
				return answered({ finished: true });
			},
		}),
		defineTool({
			name: "cleanup",
			scope: "main",
			description:
				"Removes the worktrees and merged branches of the members (all unless `members` names some), which must be stopped, " +
				"and once finished the merged branch's worktree. The merged branch stays. Never discards work: `kept` says what " +
				"stays and why.",
			parameters: obj({ swarm: Swarm, members: opt(arr(str(), { min: 1, max: 16 })) }),
			structuredOutputSchema: obj({ removed: arr(str()), kept: arr(str()) }),
			execute: ({ swarm, members }, api, context) =>
				inTurn(async () => {
					const state = await open(swarm, context);
					const repo = await repoOf(api, context);
					const { names } = subagents();
					const paths: string[] = [];
					const branches: string[] = [];
					const kept: string[] = [];
					const remove = async (path: string) => {
						const why = await repo.remove(path);
						if (why === undefined) paths.push(path);
						else kept.push(`${path}: ${why}`);
					};
					const drop = async (branch: string) => {
						if (await repo.deleteMerged(branch, state.integration?.branch)) branches.push(branch);
						else kept.push(`${branch}: it is not merged or still checked out`);
					};
					for (const { name, path, branch } of state.members) {
						if (members !== undefined && !members.includes(name)) continue;
						const key = names.get(name);
						if (path !== undefined && key !== undefined) {
							const live = await api.snapshot(LiveDoc, conversationId(key), context);
							if (live?.run !== undefined) {
								kept.push(`${path}: ${name} still works, stop it first`);
								continue;
							}
						}
						if (path !== undefined) await remove(path);
						if (branch !== undefined) await drop(branch);
					}
					if (state.finished !== undefined) {
						if (state.integration?.path !== undefined) await remove(state.integration.path);
						// Of a start that was cut off before it could say so here; no start goes on with them now.
						for (const { name, path, branch } of await repo.cutOff(shortId(swarm))) {
							if (members !== undefined && !members.includes(name)) continue;
							await remove(path);
							if (branch !== state.integration?.branch) await drop(branch);
						}
					}
					await repo.dropChecks(shortId(swarm));
					const { changes } = await chord(
						async (ctx) => (await getThingWith(SwarmKind, swarm, "read", ctx)).flow.value,
						context,
					);
					// A change's repository may be gone since.
					for (const folder of new Set(changes.map((change) => change.folder)))
						await (await Repo.at(api.env!, context, folder).catch(() => undefined))?.dropChecks(shortId(swarm));
					await work(swarm, context, (to, ctx) => to.cleaned({ paths, branches }, ctx));
					return answered({ removed: [...paths, ...branches], kept });
				}),
		}),
		...stageTools(session, callerOf, machineOf),
	];
}
