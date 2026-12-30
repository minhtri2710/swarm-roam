// The swarm kind: one swarm of a session, with its plan, members, tasks, checks and notes. The session's agents write it
// through their tools (Work); only people approve, edit or stop (Decide).
import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	participant,
	Server,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const MAX_MEMBERS = 16;
export const MAX_TASKS = 200;
export const MAX_NOTES = 200;
export const COORDINATOR = "coordinator";

const Goal = str({ min: 1, max: 4_000 });

export const Level = oneOf("easy", "medium", "hard");
export type Level = Static<typeof Level>;

/** A member as the plan gave it up to version 3. */
const PLAN_MEMBER_V3 = {
	name: str({ min: 1, max: 40 }),
	brief: str({ min: 1, max: 8_000 }),
	model: opt(ModelChoice),
	worktree: opt(bool()),
	verifier: opt(bool()),
};
/** `path`, `folder`: its worktree and where it works in it; `branch`: its branch. Gone once cleaned up. */
const STARTED = { started: opt(bool()), path: opt(str()), folder: opt(str()), branch: opt(str()) };
const MemberV3 = obj({ ...PLAN_MEMBER_V3, ...STARTED });

/** A member as the plan gives it. `level`: names its model when it starts, unless `model` does. */
const PLAN_MEMBER = { ...PLAN_MEMBER_V3, level: opt(Level) };
export const PlanMember = obj(PLAN_MEMBER);
export type PlanMember = Static<typeof PlanMember>;
export const Member = obj({ ...PLAN_MEMBER, ...STARTED });
export type Member = Static<typeof Member>;

/** A check of a commit. `command`, `exitCode` (null: killed) and `output` say which command failed and how. */
export const Verdict = obj({
	sha: str(),
	pass: bool(),
	by: str(),
	at: int(),
	summary: opt(str()),
	command: opt(str()),
	exitCode: opt(union([int(), nul()])),
	output: opt(str()),
});
export type Verdict = Static<typeof Verdict>;

export const TASK_STATUSES = ["open", "in_progress", "blocked", "done"] as const;
export const TaskStatus = oneOf(...TASK_STATUSES);

/**
 * `failures`: failed commits since the last pass, two at most. `proven`: the whole passed after its parts were done.
 * `repair`: the failure that sent parts back, once. `notice`: what the coordinator was last told about it.
 */
export const Task = obj({
	id: str(),
	title: str(),
	owner: str(),
	status: TaskStatus,
	after: opt(arr(str())),
	parent: opt(str()),
	doneAt: opt(int()),
	verdict: opt(Verdict),
	failures: opt(arr(Verdict)),
	proven: opt(bool()),
	repair: opt(obj({ failure: Verdict, reported: opt(bool()) })),
	notice: opt(str()),
});
export type Task = Static<typeof Task>;

const TaskId = str({ min: 1, max: 48 });
/** A task to add, or the fields of a known one to change; `parent: ""` and `after: []` clear. */
export const TaskItem = obj({
	id: TaskId,
	title: opt(str({ min: 1, max: 300 })),
	owner: opt(str({ min: 1, max: 40 })),
	status: opt(TaskStatus),
	after: opt(arr(TaskId, { max: 50 })),
	parent: opt(str({ max: 48 })),
});
export type TaskItem = Static<typeof TaskItem>;

const NoteV1 = obj({ by: str(), at: int(), text: str() });
/** A post on the board. `n`: its number, which goes on when old posts are dropped; `to`: the members it names. */
const Note = obj({ n: int(), by: str(), to: arr(str()), at: int(), text: str() });
export type Note = Static<typeof Note>;
export const Integration = obj({ branch: str(), path: opt(str()), sha: str(), verdict: opt(Verdict) });

const SWARM = {
	/** Goes up with every change of the plan and every stop: an approval names the one it is for. */
	revision: int(),
	goal: str(),
	members: arr(MemberV3),
	approved: bool(),
	/** The commit members' branches start from. */
	base: opt(str()),
	integration: opt(Integration),
	tasks: arr(Task),
	finished: opt(str()),
};
export const SwarmStateV1 = obj({ ...SWARM, notes: arr(NoteV1) });
export type SwarmStateV1 = Static<typeof SwarmStateV1>;
export const SwarmStateV2 = obj({ ...SWARM, notes: arr(Note) });
export type SwarmStateV2 = Static<typeof SwarmStateV2>;
export const SwarmState = obj({ ...SWARM, members: arr(Member), notes: arr(Note) });
export type SwarmState = Static<typeof SwarmState>;

const PlanV3 = obj({ goal: Goal, members: arr(obj(PLAN_MEMBER_V3), { min: 1, max: MAX_MEMBERS }) });
export const Plan = obj({ goal: Goal, members: arr(PlanMember, { min: 1, max: MAX_MEMBERS }) });
export type Plan = Static<typeof Plan>;

export const MAX_OPEN_CHANGES = 5;

/**
 * A step every change goes through: a checklist (`items`) or `commands`. `waits`: not before the changes it comes after
 * are done. `approval`: a person approves the commit first. `onFail`: whether the same commit may try again.
 */
export const Stage = obj({
	name: str({ min: 1, max: 60 }),
	by: oneOf("maker", "judge", "coordinator", "anyone"),
	items: opt(arr(str({ min: 1, max: 300 }), { min: 1, max: 20 })),
	commands: opt(arr(str({ min: 1, max: 2_000 }), { min: 1, max: 8 })),
	/** Where the commands push to: they pass only once each push address has the commit there. */
	branch: opt(str({ min: 1, max: 200 })),
	/** Only one such stage runs at a time on this Pi. */
	heavy: opt(bool()),
	/** For each command. */
	minutes: opt(int({ min: 1, max: 120 })),
	waits: opt(bool()),
	approval: opt(bool()),
	onFail: oneOf("fix", "retry"),
});
export type Stage = Static<typeof Stage>;

/** `why`: why it is proposed. */
export const PROPOSAL = {
	name: str({ min: 1, max: 60 }),
	stages: arr(Stage, { min: 1, max: 12 }),
	why: str({ max: 2_000 }),
};
/** `swarm`: whose agent proposed it, and whose board asks. */
export const Workflow = obj({
	...PROPOSAL,
	version: int({ min: 1 }),
	swarm: str(),
	status: oneOf("proposed", "accepted", "declined", "replaced"),
	proposedBy: str(),
	proposedAt: int(),
	decidedBy: opt(str()),
	decidedAt: opt(int()),
});
export type Workflow = Static<typeof Workflow>;

/** `address` as people read it, without a sign-in; `id`: the same only for the very same address, its sign-in too. */
export const Push = obj({ address: str(), id: str() });
export type Push = Static<typeof Push>;
const Pushes = arr(Push, { max: 20 });
/**
 * The person's git settings a stage's git gets: hashes of all and of those with one key, whose values can be passwords, and
 * the keys that can send git elsewhere or run a program (`odd`).
 */
export const GitSettings = obj({ id: str(), keys: arr(obj({ key: str(), id: str() })), odd: arr(str()) });
export type GitSettings = Static<typeof GitSettings>;
export const FOLDER = str({ min: 1, max: 4_000 });
/** `lines`: how many it changes against the remote's main branch; `pushes`: where a push to origin went then; `settings`: as last found; `repo`: the main checkout, one for all its worktrees. */
export const Commit = obj({
	...{ sha: str(), by: str(), conversation: ConversationKey, at: int(), lines: int() },
	repo: FOLDER,
	pushes: Pushes,
	settings: GitSettings,
});
export type Commit = Static<typeof Commit>;

/** `after`: the changes that must be done first; `version`: of the workflow it began with, and keeps. */
export const TITLE = str({ min: 1, max: 200 });

const CHANGE = {
	n: int(),
	title: TITLE,
	folder: FOLDER,
	workflow: str(),
	version: int(),
	after: arr(int()),
	commits: arr(Commit),
	status: oneOf("open", "done", "dropped"),
	/** A person dropped it instead of letting it go on: the last evidence then. */
	settled: opt(int()),
};
export const Change = obj(CHANGE);
export type Change = Static<typeof Change>;

export const Answer = obj({
	item: str({ min: 1, max: 300 }),
	answer: oneOf("pass", "fail", "n/a"),
	note: opt(str({ max: 2_000 })),
});
export type Answer = Static<typeof Answer>;

/** What a stage's commands run on: the change's repository, where a push from it goes, and the commands. */
const TARGET = {
	...{ folder: FOLDER, pushes: Pushes, settings: GitSettings },
	...{ commands: arr(str()), branch: opt(str()) },
};
/** Whether each push address has the commit, in their order; `unknown`: it could not be asked. */
const Arrived = arr(oneOf("there", "missing", "unknown"), { max: 20 });
export type Arrived = Static<typeof Arrived>;
/** `change`, `stage`: whose branch was looked for. */
const Look = obj({ at: int(), change: int(), stage: str(), states: Arrived });
export const Target = obj(TARGET);
export type Target = Static<typeof Target>;

const RunId = str({ min: 1, max: 64 });

/**
 * What was said or found of one commit at one stage. `approved`, `sentBack` and `goOn` (try again after two failed
 * commits) are a person's, on the `target` they saw, and so is `arrived`: a push that may have run did; `n` numbers a change's evidence.
 */
export const Evidence = obj({
	n: int(),
	change: int(),
	commit: str(),
	stage: str(),
	kind: oneOf("result", "approved", "sentBack", "goOn", "arrived"),
	pass: bool(),
	by: str(),
	at: int(),
	note: opt(str({ max: 4_000 })),
	answers: opt(arr(Answer)),
	command: opt(str()),
	exitCode: opt(union([int(), nul()])),
	output: opt(str()),
	target: opt(Target),
	/** The runs without a result that a person was shown with this decision, and so decided on. */
	lost: opt(arr(RunId)),
	/** A hash of the `node_modules` its commands began with; empty: none. */
	packages: opt(str()),
});
export type Evidence = Static<typeof Evidence>;

const DOING = { change: int(), stage: str(), commit: str() };
const NOTICES = arr(obj({ id: str(), text: str() }));
/** `begun`: the stages whose commands began and gave no result yet, and the last evidence then; `notices`: what the coordinator was told last. */
export const Flow = obj({
	changes: arr(Change),
	evidence: arr(Evidence),
	begun: arr(obj({ run: RunId, ...DOING, by: str(), at: int(), n: int(), target: Target, arrived: opt(Look) })),
	notices: NOTICES,
	/** The number of the last evidence when a person last stopped the swarm: approvals up to it no longer count. */
	stopped: opt(int()),
});
export type Flow = Static<typeof Flow>;

const RUN = { run: RunId, session: SessionId, swarm: str(), ...DOING, heavy: bool(), lane: bool() };
/** A stage whose commands wait or run now. `ahead`: how many go first; `lane`: the Lane plugin runs them. */
export const RunRow = obj({
	...{ ...RUN, ahead: int(), started: bool() },
	/** It has read the installed packages for a second or more, before its commands begin. */
	reading: opt(bool()),
});
export type RunRow = Static<typeof RunRow>;

/** What an open change waits for. */
const Needs = oneOf("commit", "fix", "decision", "changes", "approval", "stage");

/** `at`, `needs`: where an open change stands (`src/changes.ts`); `blockers`: the changes it still waits for. */
export const ChangeView = obj({
	...CHANGE,
	stages: arr(Stage),
	evidence: arr(Evidence),
	at: opt(int()),
	needs: opt(Needs),
	/** Its commands began, and nobody knows how that ended: only a person's new approval lets them run again. */
	mayHaveRun: opt(bool()),
	/** The runs that make it so, of whatever change: a decision names them. */
	lost: opt(arr(obj({ run: RunId, change: int(), stage: str(), commands: arr(str()), at: int() }))),
	/** What the last look at the push addresses found then. */
	arrived: opt(Look),
	/** It waits for an approval once more, as these git settings changed; none named: only their order. */
	settingsChanged: opt(arr(str())),
	/** Commands ran on its newest commit with other installed packages than before. */
	packagesChanged: opt(bool()),
	blockers: arr(int()),
	run: opt(RunRow),
});
export type ChangeView = Static<typeof ChangeView>;

/** Why the server leaves a stage's folder: nothing proves whose it is, deleting it failed, or its machine is another. */
export const Kept = oneOf("unsure", "failed", "away");
export type Kept = Static<typeof Kept>;

/** `workflows`: the accepted ones, and what this swarm's agent proposes; `changes`: the open ones first, in their order. */
export const FlowView = obj({
	...{ workflows: arr(Workflow), changes: arr(ChangeView), notices: NOTICES },
	/** Folders of killed stages that stay, each with a copy of git settings. */
	kept: opt(arr(obj({ path: str(), why: Kept }))),
});
export type FlowView = Static<typeof FlowView>;

const By = str({ min: 1, max: 200 });
export const Judged = obj({ unproven: opt(str()), notice: opt(str()) });

export const SwarmKindV1 = swarmPlugin.thing("swarm", {
	version: 1,
	make: { atLeast: editor, for: "agents" },
	state: { swarm: SwarmStateV1 },
	methods: {
		approve: method(obj({ revision: int() })),
		edit: method(obj({ revision: int(), plan: PlanV3 })),
		/** Stops the members and takes the approval back. `conversations` is not read: the server knows the members'. */
		stop: method(obj({ conversations: arr(ConversationKey, { max: MAX_MEMBERS }) })),
		plan: method(PlanV3),
		started: method(obj({ base: opt(str()), members: arr(MemberV3, { max: MAX_MEMBERS }) })),
		setTasks: method(obj({ items: arr(TaskItem, { min: 1, max: 50 }), by: By }), arr(Task)),
		note: method(obj({ text: str({ min: 1, max: 4_000 }), by: By })),
		/** `since`: when the check began; `head`: the merged branch's commit then. */
		judge: method(
			obj({
				task: opt(TaskId),
				verdict: Verdict,
				since: int(),
				head: opt(str()),
				failedParts: opt(arr(TaskId, { max: MAX_TASKS })),
			}),
			Judged,
		),
		integrated: method(Integration),
		cleaned: method(obj({ paths: arr(str()), branches: arr(str()) })),
		finish: method(obj({ summary: str({ min: 1, max: 4_000 }) })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["swarm"], atLeast: viewer },
		decide: {
			label: messages.message("tickDecide"),
			for: "people",
			gives: ["read", "approve", "edit", "stop"],
			atLeast: participant,
		},
		work: {
			label: messages.message("tickWork"),
			for: "agents",
			gives: ["read", "plan", "started", "setTasks", "note", "judge", "integrated", "cleaned", "finish"],
			atLeast: editor,
		},
	},
	input: PlanV3,
});

/**
 * Version 2: notes are posts, with a number and whom they are for. Version 3: `planAuto`, a plan under the setting that
 * swarms start without approval. Version 4: a member's `level`, and a start names its plan.
 */
export const SwarmKindV3 = SwarmKindV1.evolve((e) => e.state("swarm", SwarmStateV2)).evolve((e) =>
	e.addMembers({ methods: { planAuto: method(PlanV3) } }).changeTick("work", {
		gives: ["read", "plan", "planAuto", "started", "setTasks", "note", "judge", "integrated", "cleaned", "finish"],
	}),
);
export const SwarmKindV4 = SwarmKindV3.evolve(
	(e) =>
		e
			.state("swarm", SwarmState)
			.args("edit", obj({ revision: int(), plan: Plan }))
			.args("plan", Plan)
			.args("planAuto", Plan)
			// `revision`: the plan the members were read from.
			.args("started", obj({ revision: int(), base: opt(str()), members: arr(Member, { max: MAX_MEMBERS }) })),
	{ input: Plan },
);

/** A stage's folder on `machine`. `id` stands in a file in it; `host`: of the process. */
export const StageFolder = obj({
	id: str({ min: 1, max: 64 }),
	machine: str(),
	path: FOLDER,
	pid: int({ min: 2 }),
	host: str(),
});
export type StageFolder = Static<typeof StageFolder>;

const Doing = obj({ ...DOING, caller: obj({ name: By, conversation: ConversationKey }) });
export type Doing = Static<typeof Doing>;
const After = arr(int(), { max: 50 });
const Ran = obj({ pass: bool(), command: str(), exitCode: union([int(), nul()]), output: str({ max: 8_000 }) });

/** Version 5: changes, and the workflow they go through. */
export const SwarmKind = SwarmKindV4.evolve((e) =>
	e
		.addMembers({
			state: { flow: FlowView },
			methods: {
				/** What a person saw (`seen`: the number of the change's last evidence, 0: none): refused once any is another. */
				decideStage: method(
					obj({
						...DOING,
						seen: int({ min: 0 }),
						...TARGET,
						decision: oneOf("approved", "sentBack", "goOn", "arrived"),
						/** The runs in `ChangeView.lost` that were shown. */
						lost: opt(arr(RunId)),
						note: opt(str({ max: 2_000 })),
					}),
				),
				/** With what the person saw of it, as `ChangeView` has it: `commit` is empty before the first, `seen` 0 before evidence. */
				dropChange: method(obj({ ...DOING, seen: int({ min: 0 }), needs: Needs, lost: arr(RunId) })),
				decideWorkflow: method(obj({ name: str(), version: int(), accept: bool() })),
				/** Takes a folder kept as `away` off the board; it deletes nothing. */
				hideKept: method(obj({ path: str() })),
				propose: method(obj({ ...PROPOSAL, by: By }), int()),
				openChange: method(obj({ title: TITLE, folder: FOLDER, after: After, workflow: opt(str()) }), int()),
				updateChange: method(obj({ change: int(), after: opt(After), folder: opt(FOLDER) })),
				submit: method(
					obj({
						...{ change: int(), sha: str(), lines: int(), by: By, conversation: ConversationKey },
						repo: FOLDER,
						pushes: Pushes,
						settings: GitSettings,
						/** Which commits of the swarm's other open changes it is built on. */
						contains: arr(str()),
					}),
				),
				/** Drops it, for agents. */
				giveUp: method(obj({ change: int() })),
				/** Answers whether they pass. */
				answer: method(obj({ doing: Doing, answers: arr(Answer, { max: 20 }) }), bool()),
				/** Refuses commands that may not begin now, before they wait for their turn. */
				ready: method(Doing),
				/** `target`: as the worker found it right before a command. */
				begin: method(obj({ run: RunId, doing: Doing, target: Target })),
				/** The result of a run that `begin` allowed. `arrived`: for a pass of a stage with a branch. */
				ran: method(obj({ run: RunId, result: Ran, packages: opt(str({ max: 64 })), arrived: opt(Arrived) })),
				/** Before such a look: refuses one through other git settings than the stage ran with. */
				mayLook: method(obj({ doing: Doing, settings: GitSettings })),
				/** A new look, for a stage that may have run. */
				looked: method(obj({ doing: Doing, arrived: Arrived })),
				/** Before a stage's folder is made: the server clears it should process `pid`, which makes it, be killed. */
				holds: method(StageFolder),
				/** That folder is gone. */
				letsGo: method(obj({ id: str() })),
				/** That run ended without one; `began`: false where none of its commands can have started. */
				cut: method(obj({ run: RunId, began: bool() })),
			},
		})
		.changeTick("read", { gives: ["swarm", "flow"] })
		.changeTick("decide", {
			gives: ["read", "approve", "edit", "stop", "decideStage", "dropChange", "decideWorkflow", "hideKept"],
		})
		.changeTick("work", {
			gives: [
				"read",
				"plan",
				"planAuto",
				"started",
				"setTasks",
				"note",
				"judge",
				"integrated",
				"cleaned",
				"finish",
				"propose",
				"openChange",
				"updateChange",
				"submit",
				"giveUp",
				"answer",
				"ready",
				"begin",
				"ran",
				"mayLook",
				"looked",
				"holds",
				"letsGo",
				"cut",
			],
		}),
);

/** A stage's place in the line, held by its session's own worker while its commands wait and run: it goes with the call. */
export const Run = swarmPlugin.remote("run", {
	version: 1,
	params: RUN,
	hostAddress: () => Server(),
	admission: obj({}),
	state: { turn: obj({ ahead: int(), started: bool() }) },
	/** Says that it starts now; false, and nothing may run, while another goes first. */
	methods: { start: method(obj({}), bool()), reads: method(obj({ on: bool() })) },
});

export type SwarmId = IdOf<typeof SwarmKind>;

/** The answers of a plan's card, as Pi's own card shows them. Neither does anything to the swarm. */
export const CARD_ANSWERS = { approved: "Approved", notNow: "Not now" } as const;

/**
 * A plan that waits, as a card in the conversation and the Inbox. Its button approves on the swarm itself. Everyone who was
 * asked can read a request for good, also once they may no longer open the session: it holds no word of the plan, and the
 * card draws that from the swarm itself.
 */
export const PlanCard = swarmPlugin.request("plan", {
	version: 2,
	input: obj({ swarm: str<SwarmId>(), revision: int() }),
	answer: obj({ text: oneOf(CARD_ANSWERS.approved, CARD_ANSWERS.notNow) }),
	raisedBy: "agents",
	workerRaise: true,
	// The swarm tells the coordinator of an approval itself; "Not now" is none of its business.
	notice: false,
	answeredBy: { atLeast: participant },
	lasts: 30 * 86_400_000,
	title: messages.message("cardTitle"),
	describe: () => messages.in(undefined)("cardPlanned"),
	waiting: "Waiting for your approval",
	migrate: {
		// Version 1 held the goal and the members' names.
		input: (old) => {
			const { swarm, revision } = old as { swarm: SwarmId; revision: number };
			return { swarm, revision };
		},
		answer: (old) => old as { text: "Approved" | "Not now" },
	},
});

/** What else waits for a person: a change to approve or decide on, a workflow. It only leads to the board, and names nothing. */
export const WaitCard = swarmPlugin.request("wait", {
	version: 1,
	input: obj({ swarm: str<SwarmId>(), waits: oneOf("approval", "decision", "workflow") }),
	answer: obj({}),
	raisedBy: "agents",
	workerRaise: true,
	// The swarm tells the coordinator what was decided; a card that closes is none of its business.
	notice: false,
	answeredBy: { atLeast: participant },
	lasts: 30 * 86_400_000,
	title: messages.message("waitTitle"),
	describe: ({ waits }) => messages.in(undefined)("waitFor", waits),
});

export const Settings = obj({ auto: bool() });
export const FIRST_SETTINGS = { auto: false };

/** Only people change it: an agent that could would approve its own plans. */
export const SettingsKind = swarmPlugin.thing("settings", {
	version: 1,
	override: true,
	make: { atLeast: admin, for: "people" },
	seed: { name: "Swarm", input: {} },
	state: { settings: Settings },
	methods: { set: method(Settings) },
	ticks: {
		read: { label: messages.message("tickSettings"), gives: ["settings"], atLeast: viewer },
		edit: { label: messages.message("tickEditSettings"), for: "people", gives: ["read", "set"], atLeast: admin },
	},
	input: obj({}),
});

export const SwarmBoard = swarmPlugin.view("board");
