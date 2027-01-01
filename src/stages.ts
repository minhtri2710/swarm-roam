// The tools for changes and their workflow, and how a stage's commands wait for their turn.
import { hostname } from "node:os";
import {
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	described,
	int,
	invalid,
	obj,
	opt,
	type SessionId,
	sleep,
	str,
	until,
	uuidv7,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	Answer,
	type Arrived,
	ChangeView,
	COORDINATOR,
	Evidence,
	type FlowView,
	FOLDER,
	type GitSettings,
	PROPOSAL,
	Run,
	type RunRow,
	type SwarmId,
	SwarmKind,
	TITLE,
	Workflow,
} from "../contract.ts";
import { Repo, shortId } from "./git.ts";
import { named, quoted } from "./prompts.ts";
import { agentShell, hasLane, keptBack, markOf } from "./shell.ts";

const Swarm = described(str<SwarmId>(), "The swarm's id, from plan");

/** What git, curl or ssh say when a remote takes nobody without a sign-in, or not this one. */
const NO_SIGN_IN =
	/authentication failed|could not read (?:username|password)|permission denied \(|returned error: 40[13]|host key verification failed/i;

/** Longer than a watcher (`shell.ts`) takes to notice that the worker of the last heavy run was killed. */
const SETTLE_MS = 2_000;
/** How long a call that gave no result may take to say so. */
const TELLS_MS = 5_000;

type Calling = Parameters<typeof getThingWith>[3];
const workOf = (swarm: SwarmId, ctx: Calling) => getThingWith(SwarmKind, swarm, "work", ctx);
type Work = Awaited<ReturnType<typeof workOf>>;
const work = <T>(swarm: SwarmId, context: Context, act: (work: Work, ctx: Calling) => Promise<T>) =>
	chord(async (ctx) => act(await workOf(swarm, ctx), ctx), context);

/** What agents read of a change: the evidence of its newest commit only. */
const shown = (change: ChangeView): ChangeView => ({
	...change,
	evidence: change.evidence.filter(({ commit }) => commit === change.commits.at(-1)?.sha),
});
const changeIn = ({ changes }: FlowView, n: number) => {
	const found = changes.find((change) => change.n === n);
	if (found === undefined) throw invalid("args", `No change ${n}`);
	return found;
};
const flowNow = (swarm: SwarmId, context: Context) =>
	chord(async (ctx) => (await getThingWith(SwarmKind, swarm, "read", ctx)).flow.value, context);

type Place = Omit<RunRow, "run" | "ahead" | "started" | "reading" | "swarm"> & { readonly swarm: SwarmId };

/**
 * Runs `act` once it is this stage's turn, and holds the turn meanwhile. Its context ends when a person stops the swarm,
 * or when the turn is lost: the link to the server was down, and another took it.
 */
type InTurn<T> = (run: string, context: Context, reads: (on: boolean) => Promise<unknown>) => Promise<T>;
const inLine = <T>(place: Place, act: InTurn<T>, context: Context): Promise<T> =>
	chord(async (ctx) => {
		const run = uuidv7();
		const { swarm } = await getThingWith(SwarmKind, place.swarm, "read", ctx);
		const seat = await ctx.get(Run, { ...place, run });
		const held = withCancel(context);
		const watch = withCancel(context);
		let ended: string | undefined;
		const end = (why: string) => {
			ended ??= why;
			held.cancel();
		};
		const stopped = async () => {
			await until(swarm, ({ approved }) => !approved, watch.context);
			end("A person stopped the swarm, or its plan changed: no stage goes on until they approve the plan.");
		};
		const lost = async () => {
			for (let refused = false; ; ) {
				await until(seat.turn, ({ started }) => !started, watch.context);
				// While the link is down it can't be told. Refused once, it may not be listed yet.
				const runs = await seat.start({}, ctx).catch(() => true);
				if (!runs && refused) return end("Another run took this one's turn. Run the stage again.");
				refused = !runs;
				await sleep(SETTLE_MS, watch.context);
			}
		};
		stopped().catch(() => {});
		try {
			do {
				await until(seat.turn, ({ ahead }) => ahead === 0, held.context);
				if (place.heavy) await sleep(SETTLE_MS, held.context);
			} while (!(await seat.start({}, ctx)));
			lost().catch(() => {});
			// Only shown: a stage goes on without it.
			return await act(run, held.context, (on) => seat.reads({ on }, ctx).catch(() => {}));
		} catch (error) {
			throw ended === undefined ? error : invalid("args", `Nothing was recorded. ${ended}`);
		} finally {
			watch.cancel();
		}
	}, context);

export function stageTools(
	session: () => SessionId,
	callerOf: (api: ToolExecutionApi) => string,
	machineOf: (api: ToolExecutionApi, context: Context) => Promise<string | undefined>,
) {
	/** Names a stage's folder to the server, which clears it should this worker be killed. */
	const holding =
		(api: ToolExecutionApi, swarm: SwarmId, context: Context) => async (folder: { id: string; path: string }) => {
			const machine = await machineOf(api, context);
			if (machine === undefined) throw invalid("args", "You work on no machine, so no stage can run");
			const held = { ...folder, machine, pid: process.pid, host: hostname() };
			await work(swarm, context, (to, ctx) => to.holds(held, ctx));
			// Not told, the server finds it gone once this worker ended.
			return () => work(swarm, context, (to, ctx) => to.letsGo({ id: folder.id }, ctx)).catch(() => {});
		};
	const envOf = ({ env }: ToolExecutionApi) => {
		if (env === undefined) throw invalid("args", "You work in no folder, so you can't reach a git repository");
		return env;
	};
	/**
	 * Says that `run` gave no result, and whether a command of it began. Unsaid, it counts as one that may have run.
	 * `context`: the call's, which goes on when a person stops the swarm. Only such a one leads to the server.
	 */
	const ended = async (api: ToolExecutionApi, swarm: SwarmId, run: string, mark: string, context: Context) => {
		const say = async () => {
			// One that still waits in the lane could begin after a mere look.
			const began = !(await keptBack(envOf(api), mark, TELLS_MS, BACKGROUND_CONTEXT));
			await work(swarm, context, (to, ctx) => to.cut({ run, began }, ctx));
		};
		// The link may be down, and the call must end.
		await Promise.race([say().catch(() => {}), sleep(TELLS_MS, BACKGROUND_CONTEXT)]);
	};
	/** Where a change's repository stays when the worktree it was opened from goes. */
	const lastingFolder = async (api: ToolExecutionApi, context: Context, folder?: string) => {
		const { main, prefix } = await Repo.at(envOf(api), context, folder);
		return `${main}/${prefix}`.replace(/\/$/, "");
	};
	/** `name` as the caller means it, whose own worktree may have another HEAD than the change's folder. */
	const commitOf = async (
		api: ToolExecutionApi,
		context: Context,
		folder: string,
		name: string,
		others: readonly string[],
	) => {
		const repo = await Repo.at(envOf(api), context, folder);
		const own = await Repo.at(envOf(api), context).catch(() => undefined);
		const sha = await (own?.main === repo.main ? own : repo).commit(name);
		return {
			...{ sha, repo: repo.main, lines: await repo.lines(sha), pushes: await repo.pushes(sha) },
			settings: await repo.settingsOf(sha),
			contains: await repo.contained(sha, others),
		};
	};

	return [
		defineTool({
			name: "workflow",
			description:
				"Reads the workflow changes go through and this swarm's changes, in the order to work on them. With `propose`, " +
				"proposes a new version of a workflow, which a person accepts or declines on the board: end your turn then. A " +
				"stage has a name; by: maker (who submitted the commit), judge (a verifier who submitted none of the change), " +
				"coordinator or anyone; items to answer, or commands that must exit 0 in a clean repository with only the commit and its history, where git runs no hooks; heavy: " +
				"true for commands that run alone; minutes for each command; branch: where the commands push to, so that they pass only " +
				"once every push address of origin has the commit there: name it for each push to a branch; approval: true when a person must approve the " +
				"commit first, and then its commands get no node_modules: they install what they need from the lockfile; waits: true on the first stage that must not begin before the changes it comes after are done, " +
				"such as the push; onFail: fix (needs a new commit) or retry (the same commit may try again).",
			parameters: obj({
				swarm: Swarm,
				propose: opt(described(obj(PROPOSAL), "All stages, in order, and why the workflow should be so")),
			}),
			structuredOutputSchema: obj({ workflows: arr(Workflow), changes: arr(ChangeView) }),
			execute: async ({ swarm, propose }, api, context) => {
				if (propose !== undefined) {
					const by = callerOf(api);
					await work(swarm, context, (to, ctx) => to.propose({ ...propose, by }, ctx));
				}
				const { workflows, changes } = await flowNow(swarm, context);
				return answered({ workflows, changes: changes.map(shown) });
			},
		}),
		defineTool({
			name: "change",
			description:
				"One change, which goes through the workflow by itself. Without `change` it opens one (title; folder of its git " +
				"repository when that isn't yours, fixed by its first commit; after: the changes that must be done first). With it, it submits a commit, sets " +
				"folder or after ([]: none), or with drop: true gives it up (coordinator only). A new commit begins at the first " +
				"stage again. Answers the change: at is its stage, needs what that waits for.",
			parameters: obj({
				swarm: Swarm,
				change: opt(described(int(), "Its number")),
				title: opt(TITLE),
				folder: opt(FOLDER),
				after: opt(arr(int(), { max: 50 })),
				workflow: opt(described(str(), "For a new one, when several are accepted")),
				commit: opt(described(str({ min: 1 }), "A commit or branch in its repository")),
				drop: opt(bool()),
			}),
			structuredOutputSchema: ChangeView,
			execute: async ({ swarm, change, title, folder, after, workflow, commit, drop }, api, context) => {
				const by = callerOf(api);
				const conversation = conversationKey(api.conversationId);
				let n = change;
				if (n === undefined) {
					if (title === undefined || drop)
						throw invalid("args", "A new change needs a title; name one to drop it");
					const at = await lastingFolder(api, context, folder);
					n = await work(swarm, context, (to, ctx) =>
						to.openChange(
							{ title, folder: at, after: after ?? [], ...(workflow === undefined ? {} : { workflow }) },
							ctx,
						),
					);
				} else {
					if (title !== undefined || workflow !== undefined)
						throw invalid("args", "The title and the workflow of a change stay as they were when it was opened");
					if (drop && by !== COORDINATOR) throw invalid("args", "Only the coordinator drops a change");
				}
				const number = n;
				if (drop) await work(swarm, context, (to, ctx) => to.giveUp({ change: number }, ctx));
				else {
					if (change !== undefined && (folder !== undefined || after !== undefined)) {
						const at = folder === undefined ? {} : { folder: await lastingFolder(api, context, folder) };
						const waits = after === undefined ? {} : { after };
						await work(swarm, context, (to, ctx) => to.updateChange({ change: number, ...at, ...waits }, ctx));
					}
					if (commit !== undefined) {
						const now = await flowNow(swarm, context);
						const others = now.changes.filter(({ n, status }) => n !== number && status === "open");
						const known = others.flatMap(({ commits }) => commits.map(({ sha }) => sha));
						const found = await commitOf(api, context, changeIn(now, number).folder, commit, known);
						await work(swarm, context, (to, ctx) =>
							to.submit({ change: number, ...found, by, conversation }, ctx),
						);
					}
				}
				return answered(shown(changeIn(await flowNow(swarm, context), number)));
			},
		}),
		defineTool({
			name: "stage",
			description:
				"Does the stage a change is at, for the commit you name. A checklist: answers has each item once, in its own " +
				"words, with pass, fail or n/a, and a note why for the last two. Commands: leave answers out, and they run with " +
				"your bash tool in a clean checkout of the commit, heavy ones once no other heavy one runs, however long that " +
				"takes: give a script that calls it no timeout. Answers the result and the change as it is then.",
			parameters: obj({
				swarm: Swarm,
				change: int(),
				stage: str(),
				commit: described(str({ min: 7 }), "The change's newest commit, which you looked at"),
				answers: opt(arr(Answer, { min: 1, max: 20 })),
			}),
			structuredOutputSchema: obj({ result: Evidence, change: ChangeView }),
			execute: async ({ swarm, change, stage: name, commit: given, answers }, api, context) => {
				const { stages, commits, folder, at, mayHaveRun } = changeIn(await flowNow(swarm, context), change);
				const newest = commits.at(-1)?.sha;
				const commit = newest?.startsWith(given) ? newest : given;
				const caller = { name: callerOf(api), conversation: conversationKey(api.conversationId) };
				const doing = { change, stage: name, commit, caller };
				const stage = stages.find((one) => one.name === name);
				if (answers !== undefined || stage?.commands === undefined)
					await work(swarm, context, (to, ctx) => to.answer({ doing, answers: answers ?? [] }, ctx));
				else {
					const { commands, heavy = false, minutes, branch, approval = false } = stage;
					const pushes = commits.at(-1)?.pushes ?? [];
					const missed = (arrived: Arrived) => {
						const which = (state: Arrived[number]) =>
							pushes.filter((_, i) => arrived[i] === state).map(({ address }) => address);
						const said = [
							["has the commit", which("there")],
							["doesn't have it", which("missing")],
							["couldn't be asked", which("unknown")],
						] as const;
						return invalid(
							"args",
							`Stage ${quoted(name)} may have run, but has not passed. Branch ${branch} there: ${said.flatMap(([what, all]) => (all.length === 0 ? [] : [`${what}: ${all.join(", ")}`])).join("; ")}. On the board a person decides what happens now: end your turn.`,
						);
					};
					if (mayHaveRun && branch !== undefined && commit === newest && stages[at!] === stage) {
						const repo = await Repo.at(envOf(api), context, folder);
						let arrived: Arrived = [];
						const none = agentShell(api, context, { stage: true });
						const look = async (gitDir: string) => {
							if (JSON.stringify(await repo.pushes(commit, gitDir)) !== JSON.stringify(pushes))
								throw new Error(
									"A push would go to another address now than when the commit was submitted: put that back",
								);
							const settings = await repo.settingsOf(commit, gitDir);
							await work(swarm, context, (to, ctx) => to.mayLook({ doing, settings }, ctx));
							arrived = await repo.arrived(gitDir, commit, branch);
						};
						await repo.check(shortId(swarm), commit, [], none, {
							after: look,
							holds: holding(api, swarm, context),
						});
						await work(swarm, context, (to, ctx) => to.looked({ doing, arrived }, ctx));
						throw missed(arrived);
					}
					await work(swarm, context, (to, ctx) => to.ready(doing, ctx));
					const lane = heavy && (await hasLane(api, context));
					const place = { session: session(), swarm, change, stage: name, commit, heavy, lane };
					await inLine(
						place,
						async (run, held, reads) => {
							const repo = await Repo.at(envOf(api), held, folder);
							const shell = agentShell(api, held, {
								stage: true,
								...(minutes === undefined ? {} : { timeout: minutes * 60 }),
								...(heavy ? { heavy: lane ? "lane" : "own" } : {}),
							});
							// Before each command: one that ran may have changed where a push goes.
							let arrived: Arrived | undefined;
							let packages: string | undefined;
							let above: readonly string[] = [];
							let settings: GitSettings | undefined;
							const failed = await repo.check(
								shortId(swarm),
								commit,
								commands,
								async (command, at, gitDir) => {
									settings = await repo.settingsOf(commit, gitDir);
									const now = { folder, pushes: await repo.pushes(commit, gitDir), settings, commands };
									const target = { ...now, ...(branch === undefined ? {} : { branch }) };
									await work(swarm, held, (to, ctx) => to.begin({ run, doing, target }, ctx));
									return shell(command, at, gitDir).catch(async (error) => {
										await ended(api, swarm, run, markOf(gitDir!), context);
										throw error;
									});
								},
								{
									holds: holding(api, swarm, context),
									// They are in neither the commit nor what a person approved.
									...(approval
										? {}
										: {
												packages: async (hash, others) => {
													above = others;
													let shown: Promise<unknown> | undefined;
													const late = setTimeout(() => {
														shown = reads(true);
													}, 1_000);
													try {
														packages = await hash;
													} finally {
														clearTimeout(late);
														if (shown !== undefined) await shown.then(() => reads(false));
													}
												},
											}),
									after: async (gitDir) => {
										if (branch === undefined) return;
										// The last command may have changed them.
										const found = [await repo.pushes(commit, gitDir), await repo.settingsOf(commit, gitDir)];
										const same = JSON.stringify(found) === JSON.stringify([pushes, settings]);
										arrived = same
											? await repo.arrived(gitDir, commit, branch)
											: pushes.map(() => "unknown" as const);
									},
								},
							);
							const passed = { command: commands.join("\n"), exitCode: 0, output: "" };
							const ran = failed ?? passed;
							const empty = await repo.submodules(commit);
							const said =
								empty.length === 0
									? []
									: [
											`A stage has no submodules, their folders are empty: ${empty.slice(0, 5).map(named).join(", ")}`,
										];
							if (above.length > 0)
								said.unshift(
									`Packages from ${above.map(named).join(", ")} may have been used, which are not compared`,
								);
							if (failed !== undefined && failed.exitCode !== null) {
								if (approval && (await repo.installed()))
									said.unshift(
										"A possible reason: a stage with an approval has no node_modules, so its commands must install what they need from the lockfile",
									);
								const refused = NO_SIGN_IN.test(failed.output);
								const own = refused || /\bpush\b/.test(failed.command) ? await repo.ownSignIn() : [];
								if (own.length > 0)
									said.unshift(
										`${refused ? "The push had no sign-in" : "A possible reason"}: only the repository's own git settings name one (${own.join(", ")}), which a stage doesn't have. Set it in your global git settings`,
									);
							}
							const output = [...said, ran.output].filter(Boolean).join("\n");
							const result = { pass: failed === undefined, ...ran, output };
							// They ran, so it is recorded, also when the swarm was stopped at that moment.
							await work(swarm, context, (to, ctx) =>
								to.ran(
									{
										run,
										result,
										...(packages === undefined ? {} : { packages }),
										...(arrived === undefined ? {} : { arrived }),
									},
									ctx,
								),
							);
							if (arrived?.some((one) => one !== "there")) throw missed(arrived);
						},
						context,
					);
				}
				const now = changeIn(await flowNow(swarm, context), change);
				const result = now.evidence.findLast((one) => one.commit === commit && one.stage === name);
				if (result === undefined) throw new Error("The result is not there");
				return answered({ result, change: shown(now) });
			},
		}),
	];
}
