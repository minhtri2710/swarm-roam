// A swarm's changes on the server: what its agents and people do to them, by the rules of `changes.ts`. Kept beside the
// swarm's state, not in it, so that a version without changes still reads that.
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	forbidden,
	invalid,
	isChordError,
	type PiRoamPrincipal,
	reportError,
	type Self,
	until,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	type Arrived,
	type Change,
	type ChangeView,
	type Commit,
	type Doing,
	type Evidence,
	Flow,
	type FlowView,
	type GitSettings,
	type RunRow,
	SettingsKind,
	type SwarmId,
	SwarmKind,
	type SwarmState,
	type Target,
	type Workflow,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { swarmPlugin } from "../plugin.ts";
import {
	accepted,
	acts,
	blockers,
	changedKeys,
	changeOf,
	checkStages,
	failedElsewhere,
	failedInARow,
	mayDecide,
	mayDo,
	type Need,
	oneLine,
	opened,
	ordered,
	passes,
	plainName,
	sameTarget,
	sameWork,
	standing,
	submitted,
	targetOf,
	waiting,
	withSettings,
} from "./changes.ts";
import { Folders } from "./folders.ts";
import { decidedText, droppedText, quoted, workflowText } from "./prompts.ts";
import { ruled } from "./ruled.ts";
import { Runs } from "./runs.ts";
import { type Told, Workflows } from "./workflows.ts";

type Call = Ctx<PiRoamPrincipal>;

export const FlowValue = swarmPlugin.thingValue(SwarmKind, "flow", {
	version: 1,
	schema: Flow,
	empty: { changes: [], evidence: [], begun: [], notices: [] },
});

/** Closed changes the page and agents still see, the newest. */
const CLOSED_SHOWN = 20;
const NOTICES_KEPT = 20;

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const evidenceOf = ({ evidence }: Flow, n: number) => evidence.filter(({ change }) => change === n);

function stagesOf(workflows: readonly Workflow[], { n, workflow, version }: Change) {
	const found = workflows.find((one) => one.name === workflow && one.version === version);
	if (found === undefined) throw new Error(`The workflow of change ${n} is gone`);
	return found.stages;
}

/** The runs that began and are gone without a result, besides `own`. */
const lostOf = ({ begun }: Flow, swarm: string, runs: readonly RunRow[], own?: string) =>
	begun.filter(({ run }) => run !== own && !runs.some((one) => one.swarm === swarm && one.run === run));

function viewOf(swarm: string, flow: Flow, workflows: readonly Workflow[], runs: readonly RunRow[]): FlowView {
	const { changes } = flow;
	const inARow = failedInARow(changes, flow.evidence, (change) => stagesOf(workflows, change));
	const view = (change: Change): ChangeView => {
		const stages = stagesOf(workflows, change);
		const evidence = evidenceOf(flow, change.n);
		const now =
			change.status === "open"
				? standing(
						changes,
						change,
						stages,
						evidence,
						flow.stopped,
						lostOf(flow, swarm, runs),
						inARow,
						flow.evidence,
					)
				: undefined;
		const run = runs.find((one) => one.swarm === swarm && one.change === change.n);
		const newest = change.commits.at(-1);
		const packages = new Set(
			flow.evidence.flatMap(({ commit, packages }) =>
				commit === newest?.sha && packages !== undefined ? [packages] : [],
			),
		);
		const approved = evidence.findLast(
			({ kind, commit, stage }) => kind === "approved" && commit === newest?.sha && stage === now?.stage.name,
		);
		const before = approved?.target?.settings ?? now?.cut?.target.settings;
		const other = now?.needs === "approval" && before !== undefined && before.id !== newest!.settings.id;
		return {
			...change,
			stages,
			evidence,
			blockers: change.status === "open" ? blockers(changes, change) : [],
			...(now === undefined ? {} : { at: now.at, needs: now.needs }),
			...(now?.mayHaveRun
				? {
						mayHaveRun: true,
						lost: now.lost.map(({ run, change, stage, target, at }) => ({
							...{ run, change, stage, at, commands: target.commands },
						})),
					}
				: {}),
			...(now?.mayHaveRun && now.cut?.arrived ? { arrived: now.cut.arrived } : {}),
			...(other ? { settingsChanged: changedKeys(before, newest!.settings) } : {}),
			...(packages.size > 1 ? { packagesChanged: true } : {}),
			...(run === undefined ? {} : { run }),
		};
	};
	const closed = changes.filter(({ status }) => status !== "open").toReversed();
	return {
		workflows: workflows.filter(
			(one) => one.status === "accepted" || (one.status === "proposed" && one.swarm === swarm),
		),
		changes: [...ordered(changes), ...closed.slice(0, CLOSED_SHOWN)].map(view),
		notices: flow.notices,
	};
}

/** Refuses who may not edit Swarm's settings for the whole Pi, which a workflow is one of. */
async function mayAccept(ctx: Call): Promise<string> {
	const { principal } = ctx;
	if (principal?.kind !== "person") throw forbidden("Only a person accepts a workflow");
	const { thing } = await ctx.get(OneThing, { kind: SettingsKind.name });
	const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
	const { answers } = await ctx.get(Gives, { workspace, callerKey: callerKey(principal) });
	const settings = await until(thing, (id) => id !== "", ctx);
	if (!(await until(answers, () => true, ctx))[settings]?.ticks.includes("edit"))
		throw forbidden("You may not edit Swarm's settings", { message: messages.message("mayNotAccept") });
	return principal.name;
}

type Around = {
	readonly self: Self<PiRoamPrincipal>;
	readonly thing: SwarmId;
	readonly workspace: WorkspaceId;
	readonly swarm: () => SwarmState;
	/** Refuses a person who may not decide on this swarm's work, and answers their name. */
	readonly mayDecideHere: (ctx: Call) => Promise<string>;
	/** Tells the coordinator; a repeat of the id is dropped. */
	readonly tell: (id: string, text: string) => Promise<unknown>;
};

export function flowOf({ self, thing, workspace, swarm, mayDecideHere, tell }: Around) {
	const stored = FlowValue.at(self, thing);
	const store = self.get(Workflows, {});
	const { rows } = self.get(Runs, {});
	const { folders, hide } = self.get(Folders, {});

	const unfinished = () => {
		if (swarm().finished !== undefined) throw new Error("This swarm is finished");
	};
	const running = () => {
		unfinished();
		if (!swarm().approved)
			throw new Error("The swarm isn't approved: no stage goes on until a person approves the plan");
	};
	const change = async <T>(rule: (next: Flow) => T, ctx: Call): Promise<T> => {
		let answer: { value: T } | undefined;
		await stored.update((current) => {
			const next = copy(current);
			answer = { value: ruled(() => rule(next)) };
			return copy(next);
		}, ctx);
		return answer!.value;
	};
	/** Saves a decision and tells the coordinator what `save` answers, also when the server stops in between. */
	const announced = async (
		save: (id: string) => Promise<string | undefined>,
		ctx: Call,
		of: Pick<Told, "workflow"> = {},
	): Promise<void> => {
		const id = `flow:${uuidv7()}`;
		await store.tell({ id, swarm: thing, workspace, ...of }, ctx);
		let text: string | undefined;
		try {
			text = await save(id);
		} catch (error) {
			await store.told({ id }, ctx);
			throw error;
		}
		if (text !== undefined) {
			const said = text;
			try {
				// A link that dropped doesn't tell whether it was heard: sent again, a repeat is dropped.
				await tell(id, said).catch((error) => {
					if (isChordError(error) && error.code === "unavailable") return tell(id, said);
					throw error;
				});
			} catch (error) {
				reportError("swarm: telling the coordinator of a decision", error, BACKGROUND_CONTEXT);
				throw forbidden("The coordinator could not be told", { message: messages.message("savedNotTold") });
			}
		}
		await store.told({ id }, ctx);
	};
	const telling = (rule: (next: Flow) => string | undefined, ctx: Call) =>
		announced(
			(id) =>
				change((next) => {
					const said = rule(next);
					if (said !== undefined) next.notices = [...next.notices, { id, text: said }].slice(-NOTICES_KEPT);
					return said;
				}, ctx),
			ctx,
		);
	const put = (next: Flow, one: Change) => {
		next.changes = next.changes.map((other) => (other.n === one.n ? one : other));
	};
	const stagesIn = (one: Change) => stagesOf(store.workflows.value, one);
	const standingOf = (next: Flow, one: Change, own?: string) =>
		standing(
			next.changes,
			one,
			stagesIn(one),
			evidenceOf(next, one.n),
			next.stopped,
			lostOf(next, thing, rows.value, own),
			failedInARow(next.changes, next.evidence, stagesIn),
			next.evidence,
		);
	const add = (next: Flow, one: Omit<Evidence, "n" | "at">) => {
		next.evidence.push({ ...one, n: (next.evidence.at(-1)?.n ?? 0) + 1, at: Date.now() });
		const now = changeOf(next.changes, one.change);
		if (standingOf(next, now) === undefined) put(next, { ...now, status: "done" });
	};
	/** Refuses change `n` a commit that failed in another, and one built on what a person has yet to decide on. */
	const notFailed = (next: Flow, n: number, sha: string, contains: readonly string[] = []) => {
		for (const one of [sha, ...contains]) {
			const failed = failedElsewhere(next.changes, next.evidence, stagesIn, n, one);
			if (failed === undefined) continue;
			const other = next.changes.find((change) => change.n === failed.change)!;
			const [commit, waits] = [
				failed.commit.slice(0, 7),
				other.status === "open" && standingOf(next, other)?.needs === "decision",
			];
			if (waits)
				throw new Error(
					`This is, or is built on, commit ${commit}, which failed in change ${other.n}, which waits for a person to decide`,
				);
			if (one === sha)
				throw new Error(
					`Commit ${commit} failed stage ${quoted(failed.stage)} in change ${other.n}: it needs a mended one`,
				);
		}
	};
	/** The stage, once it is its turn and the caller's. */
	const allowed = (next: Flow, { change: n, stage, commit, caller }: Doing, run?: string) => {
		running();
		const one = changeOf(next.changes, n);
		notFailed(next, n, commit);
		const verifier = swarm().members.some(({ name, verifier }) => name === caller.name && verifier);
		return mayDo(one, standingOf(next, one, run), stage, commit, { ...caller, verifier }, next.changes);
	};
	/** What a look found, one answer for each push address. */
	const lookOf = ({ commits }: Change, arrived: Arrived = []): Arrived => {
		if (arrived.length === 0 || arrived.length !== commits.at(-1)!.pushes.length)
			throw new Error("Say of each push address whether the commit is there");
		return arrived;
	};
	/** The change whose stage `doing` may have run and waits for a look, and that run. */
	const looksAt = (next: Flow, doing: Doing) => {
		unfinished();
		const one = changeOf(next.changes, doing.change);
		const now = standingOf(next, one);
		if (!now?.mayHaveRun || now.stage.name !== doing.stage || one.commits.at(-1)!.sha !== doing.commit)
			throw new Error(`Change ${one.n} doesn't wait for a look at stage ${quoted(doing.stage)}`);
		return { one, begun: next.begun.find(({ run }) => run === now.cut!.run)! };
	};
	/** Refuses what would go through other git settings than a person approved. The change says so by then. */
	const otherSettings = (changed: string[] | undefined) => {
		if (changed === undefined) return;
		throw invalid(
			"args",
			`Nothing ran: the git settings changed since the approval (${changed.join(", ") || "their order"}). On the board a person approves it anew, also once they are put back: end your turn`,
		);
	};
	const drop = (next: Flow, n: number) => {
		unfinished();
		put(next, { ...changeOf(next.changes, n), status: "dropped" });
		const waits = next.changes.filter(({ status, after }) => status === "open" && after.includes(n));
		return waits.length === 0
			? undefined
			: droppedText(
					n,
					waits.map((one) => one.n),
				);
	};
	const commands = (next: Flow, doing: Doing, run?: string) => {
		const stage = allowed(next, doing, run);
		const { commands, name } = stage;
		if (commands === undefined) throw new Error(`Stage ${quoted(name)} has no commands: answer its items`);
		const one = changeOf(next.changes, doing.change);
		const beside = next.begun.find(
			(begun) =>
				acts(stagesIn(one), name) &&
				begun.change !== one.n &&
				!lostOf(next, thing, rows.value).includes(begun) &&
				sameWork(next.changes, one, stage, begun),
		);
		if (beside !== undefined)
			throw new Error(
				`Stage ${quoted(beside.stage)} runs for the same commit in change ${beside.change} now: wait for that`,
			);
		return stage;
	};

	return {
		openChanges: () => stored.value.value.changes.filter(({ status }) => status === "open").map(({ n }) => n),
		/** Takes the approvals of stages back that have not run. */
		stop: (ctx: Call) =>
			change((next) => {
				const last = next.evidence.at(-1);
				if (last !== undefined) next.stopped = last.n;
			}, ctx),
		members: {
			flow: () =>
				self.derive([stored.value, store.workflows, rows, folders], ([flow, workflows, runs, all]) => {
					const kept = Object.values(all).flatMap(({ swarm, folder: { path }, kept: why, hidden }) =>
						swarm === thing && why !== undefined && !hidden ? [{ path, why }] : [],
					);
					return { ...viewOf(thing, flow, workflows, runs), ...(kept.length === 0 ? {} : { kept }) };
				}),
			decideStage: async (
				args: {
					change: number;
					stage: string;
					commit: string;
					seen: number;
					decision: Exclude<Evidence["kind"], "result">;
					lost?: string[];
					note?: string;
				} & Target,
				ctx: Call,
			) => {
				const by = await mayDecideHere(ctx);
				const {
					change: n,
					stage,
					commit,
					seen,
					folder,
					pushes,
					settings,
					commands,
					branch,
					decision: kind,
					lost = [],
					note,
				} = args;
				const target = { folder, pushes, settings, commands, ...(branch === undefined ? {} : { branch }) };
				await telling((next) => {
					unfinished();
					const one = changeOf(next.changes, n);
					try {
						const now = standingOf(next, one);
						mayDecide(one, now, stage, commit, kind, lost);
						if (!sameTarget(target, targetOf(one, now!.stage)))
							throw new Error(`Change ${n} has another repository, push address or command than was looked at`);
						if ((evidenceOf(next, n).at(-1)?.n ?? 0) !== seen)
							throw new Error(`There is newer evidence for change ${n} than was looked at`);
					} catch (error) {
						throw invalid("args", (error as Error).message, { message: messages.message("changeMoved") });
					}
					const said = note === undefined || note.trim() === "" ? {} : { note };
					const named = lost.length === 0 || kind === "sentBack" || kind === "goOn" ? {} : { lost };
					add(next, { change: n, commit, stage, kind, pass: kind !== "sentBack", by, target, ...named, ...said });
					return decidedText(one, stage, commit, kind, said.note);
				}, ctx);
				return null;
			},
			dropChange: async (
				{
					change: n,
					...saw
				}: { change: number; stage: string; commit: string; seen: number; needs: Need; lost: string[] },
				ctx: Call,
			) => {
				await mayDecideHere(ctx);
				await telling((next) => {
					const one = changeOf(next.changes, n);
					const now = standingOf(next, one);
					const is = {
						...{ stage: now?.stage.name, needs: now?.needs, commit: one.commits.at(-1)?.sha ?? "" },
						seen: evidenceOf(next, n).at(-1)?.n ?? 0,
						lost: now?.mayHaveRun ? now.lost.map(({ run }) => run) : [],
					};
					if ((Object.keys(is) as (keyof typeof is)[]).some((key) => `${is[key]}` !== `${saw[key]}`))
						throw invalid("args", `Change ${n} is not as it was looked at`, {
							message: messages.message("changeMoved"),
						});
					// Dropped instead of going on: that decides on the failed commits too.
					if (now?.needs === "decision") put(next, { ...one, settled: next.evidence.at(-1)!.n });
					return drop(next, n);
				}, ctx);
				return null;
			},
			decideWorkflow: async (args: { name: string; version: number; accept: boolean }, ctx: Call) => {
				await mayDecideHere(ctx);
				const by = await mayAccept(ctx);
				const save = async () => {
					await store.decide({ ...args, swarm: thing, by }, ctx);
					return workflowText(args);
				};
				await announced(save, ctx, { workflow: { name: args.name, version: args.version } });
				return null;
			},
			hideKept: async ({ path }: { path: string }, ctx: Call) => {
				await mayDecideHere(ctx);
				const held = Object.values(folders.value).find(
					(one) => one.swarm === thing && one.folder.path === path && one.kept === "away",
				);
				if (held === undefined)
					throw invalid("args", "No such folder is kept on a machine that is away", {
						message: messages.message("changeMoved"),
					});
				await hide({ id: held.folder.id }, ctx);
				return null;
			},
			propose: async (proposal: Pick<Workflow, "name" | "stages" | "why"> & { by: string }, ctx: Call) => {
				ruled(() => {
					unfinished();
					plainName("The name of a workflow", proposal.name);
					oneLine("The reason", proposal.why);
					checkStages(proposal.stages);
				});
				return store.propose({ ...proposal, swarm: thing }, ctx);
			},
			openChange: (
				{ workflow, ...asked }: Pick<Change, "title" | "folder" | "after"> & { workflow?: string },
				ctx: Call,
			) =>
				change((next) => {
					unfinished();
					const one = opened(next.changes, asked, accepted(store.workflows.value, workflow));
					next.changes.push(one);
					return one.n;
				}, ctx),
			updateChange: async (
				{ change: n, after, folder }: { change: number; after?: number[]; folder?: string },
				ctx: Call,
			) => {
				await change((next) => {
					unfinished();
					if (after !== undefined) put(next, waiting(next.changes, n, after));
					if (folder === undefined) return;
					oneLine("The folder of a change", folder);
					const one = changeOf(next.changes, n);
					// An approval is of a commit in the repository the person saw.
					if (one.commits.length > 0 && folder !== one.folder)
						throw new Error(`Change ${n} stays where it is: its commits are from ${one.folder}`);
					put(next, { ...one, folder });
				}, ctx);
				return null;
			},
			submit: async (
				{ change: n, contains, ...commit }: { change: number; contains: string[] } & Omit<Commit, "at">,
				ctx: Call,
			) => {
				await change((next) => {
					unfinished();
					const one = changeOf(next.changes, n);
					notFailed(next, n, commit.sha, contains);
					put(next, submitted(one, { ...commit, at: Date.now() }, standingOf(next, one)));
				}, ctx);
				return null;
			},
			giveUp: async ({ change: n }: { change: number }, ctx: Call) => {
				await telling((next) => {
					const now = standingOf(next, changeOf(next.changes, n));
					if (now?.cut !== undefined)
						throw invalid(
							"args",
							`Stage ${quoted(now.stage.name)} of change ${n} may have run: only a person drops it`,
						);
					if (now?.needs === "decision")
						throw invalid(
							"args",
							`Two commits failed: a person decides on the board whether change ${n} goes on`,
						);
					return drop(next, n);
				}, ctx);
				return null;
			},
			answer: ({ doing, answers }: { doing: Doing; answers: NonNullable<Evidence["answers"]> }, ctx: Call) =>
				change((next) => {
					const pass = passes(allowed(next, doing), answers);
					const { change: n, stage, commit, caller } = doing;
					add(next, { change: n, commit, stage, kind: "result", pass, by: caller.name, answers });
					return pass;
				}, ctx),
			ready: async (doing: Doing) => {
				ruled(() => commands(stored.value.value, doing));
				return null;
			},
			begin: async ({ run, doing, target }: { run: string; doing: Doing; target: Target }, ctx: Call) => {
				const changed = await change((next) => {
					const stage = commands(next, doing, run);
					const { settings } = target;
					const known = targetOf(changeOf(next.changes, doing.change), stage);
					if (!sameTarget({ ...target, settings: known.settings }, known))
						throw new Error(
							`Change ${doing.change} would push to ${target.pushes.map(({ address }) => address).join(", ")} now, or with another sign-in, not as when its commit was submitted: put that back, or make a new commit, an empty one will do`,
						);
					if (settings.id !== known.settings.id) {
						put(next, withSettings(changeOf(next.changes, doing.change), settings));
						if (standingOf(next, changeOf(next.changes, doing.change), run)?.needs !== "stage")
							return changedKeys(known.settings, settings);
					}
					const { caller, ...what } = doing;
					// Before each command. Runs that gave no result stay: only a person's word settles one.
					const at = next.begun.find((begun) => begun.run === run)?.at ?? Date.now();
					next.begun = [
						...next.begun.filter((begun) => begun.run !== run),
						{ run, ...what, by: caller.name, at, n: next.evidence.at(-1)?.n ?? 0, target },
					];
					return undefined;
				}, ctx);
				otherSettings(changed);
				return null;
			},
			mayLook: async ({ doing, settings }: { doing: Doing; settings: GitSettings }, ctx: Call) => {
				const changed = await change((next) => {
					const { one, begun } = looksAt(next, doing);
					put(next, withSettings(one, settings));
					if (settings.id === begun.target.settings.id) return undefined;
					delete begun.arrived;
					return changedKeys(begun.target.settings, settings);
				}, ctx);
				otherSettings(changed);
				return null;
			},
			ran: async (
				{
					run,
					result,
					packages,
					arrived,
				}: {
					run: string;
					packages?: string;
					result: { pass: boolean; command: string; exitCode: number | null; output: string };
					arrived?: Arrived;
				},
				ctx: Call,
			) => {
				await change((next) => {
					const begun = next.begun.find((one) => one.run === run);
					if (begun === undefined)
						throw new Error("These commands began under no stage that still waits for them");
					const change = next.changes.find(({ n }) => n === begun.change)!;
					const { branch } = stagesIn(change).find(({ name }) => name === begun.stage)!;
					if (result.pass && branch !== undefined) {
						const states = lookOf(change, arrived);
						if (states.some((one) => one !== "there")) {
							// It keeps counting as one that may have run.
							begun.arrived = { at: Date.now(), change: begun.change, stage: begun.stage, states };
							return;
						}
					}
					next.begun = next.begun.filter((one) => one !== begun);
					const { change: n, stage, commit, by } = begun;
					add(next, {
						change: n,
						stage,
						commit,
						by,
						kind: "result",
						...result,
						...(packages === undefined ? {} : { packages }),
					});
				}, ctx);
				return null;
			},
			looked: async ({ doing, arrived }: { doing: Doing; arrived: Arrived }, ctx: Call) => {
				await change((next) => {
					const { one, begun } = looksAt(next, doing);
					begun.arrived = { at: Date.now(), change: one.n, stage: doing.stage, states: lookOf(one, arrived) };
				}, ctx);
				return null;
			},
			cut: async ({ run, began }: { run: string; began: boolean }, ctx: Call) => {
				await change((next) => {
					const begun = next.begun.find((one) => one.run === run);
					if (begun === undefined) return;
					const stages = stagesOf(store.workflows.value, next.changes.find(({ n }) => n === begun.change)!);

					// A check that was ended may just run again; what comes with the push or after it may have done its work.
					if (!began || !acts(stages, begun.stage)) next.begun = next.begun.filter((one) => one !== begun);
				}, ctx);
				return null;
			},
		},
	};
}
