// The rules of changes and of the workflow they go through: pure functions. Where a change stands is not stored: it is at
// the first stage without a pass for its newest commit, so a new commit leaves old evidence and approvals behind.
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Answer,
	type Change,
	COORDINATOR,
	type Commit,
	type Evidence,
	type Flow,
	type GitSettings,
	MAX_OPEN_CHANGES,
	type Push,
	type Stage,
	type Target,
	type Workflow,
} from "../contract.ts";
import { isOneLine, unseen } from "./lines.ts";
import { quoted } from "./prompts.ts";
import { blanked } from "./secrets.ts";

/** `verifier`: whether the approved plan has it as one. */
export type Caller = { readonly name: string; readonly conversation: ConversationKey; readonly verifier: boolean };

/**
 * `commit`: none yet. `fix`: a new one. `decision`: a person's, after two failed commits. `changes`: those it comes
 * after. `approval`: a person's. `stage`: whoever does the stage.
 */
export type Need = "commit" | "fix" | "decision" | "changes" | "approval" | "stage";
export type Standing = {
	readonly at: number;
	readonly stage: Stage;
	readonly needs: Need;
	readonly mayHaveRun: boolean;
	/** The run of it that began and is gone without a result, also once a person approved it again. */
	readonly cut?: Begun | undefined;
	/** Those runs that no person decided on yet, the last at the end. */
	readonly lost: readonly Begun[];
};

type Begun = Flow["begun"][number];
const isOpen = ({ status }: Change) => status === "open";
const passed = ({ kind, pass }: Evidence) => pass && (kind === "result" || kind === "arrived");
const short = (sha: string) => sha.slice(0, 7);

/** Refuses `text` of an agent that a person would read as more than one line of the board. */
export function oneLine(what: string, text: string): void {
	if (!isOneLine(text)) throw new Error(`${what} must be one line, without control characters`);
}

/** Refuses a name with something in it that nobody sees. */
export function plainName(what: string, text: string): void {
	const found = unseen(text);
	if (found !== undefined) throw new Error(`${what} must be one line that shows all it has, but has ${found}`);
}

/** Refuses stages that could never be passed, or that would leave out a rule without saying so. */
export function checkStages(stages: readonly Stage[]): void {
	const names = new Set<string>();
	for (const { name, items, commands, heavy, minutes, branch } of stages) {
		plainName("The name of a stage", name);
		for (const item of items ?? []) oneLine(`An item of stage ${quoted(name)}`, item);
		if (commands?.some((command) => !isOneLine(command.replace(/[\n\t]/g, ""))))
			throw new Error(
				`A command of stage ${quoted(name)} has control characters in it: only line breaks and tabs may be`,
			);
		if (names.has(name)) throw new Error(`Stage ${quoted(name)} is named twice`);
		names.add(name);
		if ((items === undefined) === (commands === undefined))
			throw new Error(`Stage ${quoted(name)} needs either items or commands`);
		if (commands?.some((command) => blanked(command) !== command))
			throw new Error(
				`A command of stage ${quoted(name)} seems to have a secret in it, which everyone who reads the workflow would see: use an environment variable`,
			);
		if (items !== undefined && new Set(items).size < items.length)
			throw new Error(`Stage ${quoted(name)} has an item twice`);
		if (commands === undefined && (heavy || minutes !== undefined || branch !== undefined))
			throw new Error(`Stage ${quoted(name)} runs no commands, so heavy, minutes and branch say nothing`);
		if (branch !== undefined && !/^(?!.*(?:\.\.|\/\/|\.lock$))\w[\w./-]*$/.test(branch))
			throw new Error(`Stage ${quoted(name)} needs the plain name of a branch, such as main`);
	}
	if (!stages.some(({ waits }) => waits))
		throw new Error("One stage needs waits: true, the one no change may enter before those it comes after are done");
}

/** The newest accepted version of workflow `name`, which may be left out while there is only one. */
export function accepted(workflows: readonly Workflow[], name?: string): Workflow {
	const all = workflows.filter(({ status }) => status === "accepted");
	const names = [...new Set(all.map((one) => one.name))];
	if (names.length === 0) throw new Error("No workflow is accepted yet: propose one, and a person accepts it");
	const chosen = name ?? names[0]!;
	if (!names.includes(chosen) || (name === undefined && names.length > 1))
		throw new Error(`Name one of the accepted workflows: ${names.map((one) => quoted(one)).join(", ")}`);
	return all.filter((one) => one.name === chosen).reduce((a, b) => (b.version > a.version ? b : a));
}

export function changeOf(changes: readonly Change[], n: number): Change {
	const found = changes.find((change) => change.n === n);
	if (found === undefined) throw new Error(`No change ${n}`);
	if (!isOpen(found)) throw new Error(`Change ${n} is ${found.status}`);
	return found;
}

/** All changes `change` comes after, directly or through another. */
function before(changes: readonly Change[], { after }: Change): Set<number> {
	const found = new Set<number>();
	const visit = (n: number) => {
		if (found.has(n)) return;
		found.add(n);
		for (const next of changes.find((change) => change.n === n)?.after ?? []) visit(next);
	};
	after.forEach(visit);
	return found;
}

function checkAfter(changes: readonly Change[], change: Change): void {
	for (const n of change.after) {
		const other = changes.find((one) => one.n === n);
		if (other === undefined) throw new Error(`No change ${n} to wait for`);
		if (other.status === "dropped") throw new Error(`Change ${n} was dropped, so nothing can wait for it`);
	}
	if (before(changes, change).has(change.n))
		throw new Error(`Changes wait for each other in a circle, through ${change.n}`);
}

/** A new change, which begins without a commit. */
export function opened(
	changes: readonly Change[],
	{ title, folder, after }: Pick<Change, "title" | "folder" | "after">,
	{ name, version }: Workflow,
): Change {
	if (changes.filter(isOpen).length >= MAX_OPEN_CHANGES)
		throw new Error(`${MAX_OPEN_CHANGES} changes are open, the most a swarm may have: finish or drop one first`);
	plainName("The title of a change", title);
	oneLine("The folder of a change", folder);
	const n = Math.max(0, ...changes.map((change) => change.n)) + 1;
	const change: Change = {
		...{ n, title, folder, workflow: name, version },
		...{ after: [...new Set(after)], commits: [], status: "open" },
	};
	checkAfter(changes, change);
	return change;
}

/** Change `n` waiting for `after` instead of what it waited for. */
export function waiting(changes: readonly Change[], n: number, after: readonly number[]): Change {
	const change = { ...changeOf(changes, n), after: [...new Set(after)] };
	checkAfter(changes, change);
	return change;
}

/** The changes `change` waits for that aren't done. A dropped one counts until the wait is taken away. */
export const blockers = (changes: readonly Change[], change: Change): number[] =>
	change.after.filter((n) => changes.find((other) => other.n === n)?.status !== "done");

/** What `stage` runs on for the newest commit of `change`. */
export const targetOf = ({ folder, commits }: Change, { commands = [], branch }: Stage): Target => ({
	...(branch === undefined ? {} : { branch }),
	...{ folder, pushes: commits.at(-1)?.pushes ?? [], commands },
	settings: commits.at(-1)?.settings ?? { id: "", keys: [], odd: [] },
});
export const sameTarget = (a: Target, b: Target) =>
	JSON.stringify([a.folder, a.pushes, a.commands, a.branch, a.settings]) ===
	JSON.stringify([b.folder, b.pushes, b.commands, b.branch, b.settings]);

/** The keys of git settings that differ. None: only their order does. */
export function changedKeys(a: GitSettings, b: GitSettings): string[] {
	const idIn = ({ keys }: GitSettings, key: string) => keys.find((one) => one.key === key)?.id;
	return [...new Set([...a.keys, ...b.keys].map(({ key }) => key))]
		.filter((key) => idIn(a, key) !== idIn(b, key))
		.sort();
}
/** `change` with `settings` as those found for its newest commit. */
export const withSettings = (change: Change, settings: GitSettings): Change => ({
	...change,
	commits: change.commits.map((one, i, all) => (i === all.length - 1 ? { ...one, settings } : one)),
});

/** Whether stage `name` may do what can't be done twice: one that comes with the push or after it, or needs an approval. */
export function acts(stages: readonly Stage[], name: string): boolean {
	const at = stages.findIndex((stage) => stage.name === name);
	return (
		stages[at]?.approval === true ||
		stages[at]?.branch !== undefined ||
		stages.slice(0, at + 1).some(({ waits }) => waits)
	);
}

export const isPush = ({ commands, branch }: Pick<Stage, "commands" | "branch">) =>
	branch !== undefined || commands?.some((command) => /\bpush\b/.test(command)) === true;
/** A push address without who signs in. */
const place = ({ address }: Push) => address.replace(/^([a-z][a-z\d+.-]*:\/\/)?[^/@]*@/i, "$1");
/** Its host and path: alike for the forms one repository's address has, and now and then for two repositories. */
function roughly(push: Push): string {
	const address = place(push);
	const [, host = "", path = address] =
		/^[a-z][a-z\d+.-]*:\/\/([^/]*)(.*)$/i.exec(address) ?? /^([^/]+?):(.*)$/.exec(address) ?? [];
	const bare = path.replace(/^\/+/, "").replace(/\/*(?:\.git)?\/*$/i, "");
	return `${host.replace(/:\d+$/, "")}/${bare}`.toLowerCase();
}

const sameCommands = (a: Pick<Stage, "commands">, b: Pick<Stage, "commands">) =>
	JSON.stringify(a.commands) === JSON.stringify(b.commands);
/** Whether they do nothing but one plain push to origin. In doubt they do more. */
export const onlyPush = ({ commands = [] }: Pick<Stage, "commands">) =>
	commands.length === 1 &&
	/^git push(?: (?:-[qvuf]|--quiet|--verbose|--set-upstream|--force|--force-with-lease|--atomic))*(?: origin(?: \w[\w./:-]*)?)?$/.test(
		commands[0]!.trim(),
	);

/**
 * Whether `begun`, of whatever change, may have done what `stage` of `change` would do again with its newest commit: a push
 * to the same address, or in the same repository or with that address the same commands, a stage of that name, or before a
 * push any commands that don't say what they push.
 */
export function sameWork(
	changes: readonly Change[],
	change: Change,
	stage: Stage,
	{ change: n, stage: name, commit, target }: Begun,
): boolean {
	const newest = change.commits.at(-1);
	if (newest?.sha !== commit) return false;
	if (n === change.n) return name === stage.name;
	const places = target.pushes.map(roughly);
	const sameAddress = newest.pushes.some((one) => places.includes(roughly(one)));
	if (isPush(target) && isPush(stage)) return sameAddress;
	const repo = changes.find((one) => one.n === n)!.commits.find(({ sha }) => sha === commit)?.repo;
	return (
		(sameAddress || repo === newest.repo) && (name === stage.name || sameCommands(target, stage) || isPush(stage))
	);
}

/**
 * Whether a person's word in another change settles `begun` for `stage`. It named that run, and holds for a plain push and
 * for the commands it was given on: a word on a push says nothing of what else a stage does. That a push arrived says
 * nothing of what else that run did. A stop takes back what has not passed since.
 */
function settled(begun: Begun, stage: Stage, evidence: readonly Evidence[], stopped: number): boolean {
	return evidence.some((one) => {
		const { n, change, commit, stage: name, kind, target, lost } = one;
		if (target === undefined || !lost?.includes(begun.run)) return false;
		const passes = (later: Evidence) =>
			later.n >= n && later.change === change && later.commit === commit && later.stage === name && passed(later);
		if (n <= stopped && !evidence.some(passes)) return false;
		if (!onlyPush(stage) && !sameCommands(target, stage)) return false;
		if (kind !== "arrived") return kind === "approved";
		const where = ({ pushes, branch }: Target) => JSON.stringify([pushes.map(place), branch]);
		return onlyPush(target) && sameCommands(target, begun.target) && where(target) === where(begun.target);
	});
}

/** `begun` without a look made for another change or stage: that one's branch says nothing about this one's. */
function ownLook(begun: Begun, { n }: Change, { name }: Stage): Begun {
	const { arrived, ...rest } = begun;
	return arrived?.change === n && arrived.stage === name ? begun : rest;
}

type StagesOf = (change: Change) => readonly Stage[];
const mustFix = (stages: readonly Stage[], name: string) =>
	stages.find((stage) => stage.name === name)?.onFail === "fix";

/** The evidence up to which a person decided on failed commits, by change: they said go on, or dropped it instead. */
const decided = (changes: readonly Change[], evidence: readonly Evidence[]) => [
	...evidence.filter(({ kind }) => kind === "goOn"),
	...changes.flatMap(({ n, settled }) => (settled === undefined ? [] : [{ change: n, n: settled }])),
];

/**
 * How many commits of the swarm failed in a row, in whatever change, since a person decided on it or one passed every stage
 * that asks for a new commit. After two only a person's word counts.
 */
export function failedInARow(changes: readonly Change[], evidence: readonly Evidence[], stagesOf: StagesOf): number {
	const since = Math.max(0, ...decided(changes, evidence).map(({ n }) => n));
	const failed = new Set<string>();
	for (const { change: n, commit, stage, kind, pass, n: at } of evidence) {
		if (at <= since || (kind !== "result" && kind !== "arrived")) continue;
		const stages = stagesOf(changes.find((change) => change.n === n)!);
		if (!mustFix(stages, stage)) continue;
		if (!pass) failed.add(commit);
		else if (failed.size < 2) {
			const before = evidence.filter(
				(one) => one.change === n && one.commit === commit && passed(one) && one.n <= at,
			);
			const all = stages.filter(({ onFail }) => onFail === "fix");
			if (all.every(({ name }) => before.some((one) => one.stage === name))) failed.clear();
		}
	}
	return failed.size;
}

/** Where commit `sha` failed in another change than `n`, unless a person decided on it since. */
export const failedElsewhere = (
	changes: readonly Change[],
	evidence: readonly Evidence[],
	stagesOf: StagesOf,
	n: number,
	sha: string,
): Evidence | undefined =>
	evidence.find((one) => {
		if (one.change === n || one.commit !== sha || one.kind !== "result" || one.pass) return false;
		const other = changes.find((change) => change.n === one.change)!;
		// Nobody can say go on in a closed one: a word on another counts for it.
		const heard = decided(changes, evidence).some(
			(word) => word.n >= one.n && (word.change === other.n || !isOpen(other)),
		);
		return !heard && mustFix(stagesOf(other), one.stage);
	});

/** Where open change `change` stands; undefined: every stage passed. Approvals up to evidence `stopped`
 * don't count. `lost`: runs that began and are gone without a result. `inARow`: the swarm's `failedInARow`. */
export function standing(
	changes: readonly Change[],
	change: Change,
	stages: readonly Stage[],
	evidence: readonly Evidence[],
	stopped = 0,
	begun: Flow["begun"] = [],
	inARow = 0,
	/** Of every change. */
	all: readonly Evidence[] = evidence,
): Standing | undefined {
	const commit = change.commits.at(-1)?.sha;
	if (commit === undefined) return { at: 0, stage: stages[0]!, needs: "commit", mayHaveRun: false, lost: [] };
	const of = (name: string) => evidence.filter((one) => one.commit === commit && one.stage === name);
	const at = stages.findIndex(({ name }) => !of(name).some(passed));
	if (at === -1) return undefined;
	const stage = stages[at]!;
	const here = of(stage.name);
	const approves = ({ n, kind, target }: Evidence) =>
		n > stopped && kind === "approved" && target !== undefined && sameTarget(target, targetOf(change, stage));
	// The stage's own run is settled only here: an approval from before it is used up.
	const cuts = begun
		.filter((one) => sameWork(changes, change, stage, one))
		.filter((one) => one.change === change.n || !settled(one, stage, all, stopped))
		.map((one) => ownLook(one, change, stage));
	const lost = cuts.filter(({ run }) => !here.some((one) => approves(one) && one.lost?.includes(run)));
	const cut = lost.at(-1) ?? cuts.at(-1);
	const fixes = (one: Evidence) => one.kind === "result" && !one.pass && mustFix(stages, one.stage);
	const needs = (): Need => {
		if (here.some(({ kind }) => kind === "sentBack")) return "fix";
		if (here.some(fixes)) {
			const last = Math.max(0, ...evidence.filter(({ kind }) => kind === "goOn").map(({ n }) => n));
			const failed = new Set(evidence.filter((one) => one.n > last && fixes(one)).map((one) => one.commit));
			return failed.size < 2 && inARow < 2 ? "fix" : "decision";
		}
		if (stage.waits && blockers(changes, change).length > 0) return "changes";
		if (lost.length > 0 || (stage.approval && !here.some(approves))) return "approval";
		return "stage";
	};
	const waits = needs();
	return { at, stage, needs: waits, mayHaveRun: lost.length > 0 && waits === "approval", cut, lost };
}

/** `change` with `commit` as its newest. */
export function submitted(change: Change, commit: Commit, now: Standing | undefined): Change {
	// One given before would bring its approval back.
	if (change.commits.some(({ sha }) => sha === commit.sha))
		throw new Error(
			`Commit ${short(commit.sha)} was submitted before, and its old approvals would count again: make a new commit, an empty one will do`,
		);
	if (now?.needs === "decision")
		throw new Error(`Two commits failed: a person decides on the board whether change ${change.n} goes on`);
	return { ...change, commits: [...change.commits, commit] };
}

const NEEDS: Record<Exclude<Need, "stage">, string> = {
	commit: "has no commit yet: submit one",
	fix: "needs a new commit",
	decision: "waits for a person to decide, after two failed commits",
	changes: "waits for other changes",
	approval: "waits for a person's approval",
};

/** The commit someone names must be the one the change is at. */
function sameCommit({ n, commits }: Change, commit: string): void {
	const newest = commits.at(-1)?.sha;
	if (newest !== undefined && newest !== commit)
		throw new Error(`Change ${n} is at ${short(newest)} now, not at ${short(commit)}`);
}

const lostText = ({ change, stage, target, at }: Begun) =>
	`stage ${quoted(stage)} of change ${change} (${target.commands.map((one) => quoted(one, 2_000)).join(", ")}) began ${new Date(at).toISOString()} on this commit and gave no result`;

/** Refuses `caller` to do stage `name` of `change` at `commit`, unless it is that stage's turn and theirs. `changes`: all of the swarm. */
export function mayDo(
	change: Change,
	now: Standing | undefined,
	name: string,
	commit: string,
	caller: Caller,
	changes: readonly Change[] = [],
): Stage {
	const { n, commits } = change;
	sameCommit(change, commit);
	if (now === undefined) throw new Error(`Change ${n} passed every stage`);
	const { stage, needs } = now;
	if (stage.name !== name) throw new Error(`Change ${n} is at stage ${quoted(stage.name)}, not at ${quoted(name)}`);
	if (now.mayHaveRun)
		throw new Error(
			`Stage ${quoted(name)} of change ${n} may have run already: ${now.lost.map(lostText).join("; ")}. On the board a person decides whether it runs again. That decides on what is named here too`,
		);
	if (needs !== "stage") throw new Error(`Change ${n} ${NEEDS[needs]}`);
	const own = (one: Commit) => one.conversation === caller.conversation || one.by === caller.name;
	if (stage.by === "maker" && commits.at(-1)!.conversation !== caller.conversation)
		throw new Error(`Stage ${quoted(name)} is for ${quoted(commits.at(-1)!.by)}, who submitted the commit`);
	if (stage.by === "judge" && !caller.verifier)
		throw new Error(`Stage ${quoted(name)} is for a verifier of the approved plan`);
	const same = changes.flatMap((other) => other.commits.filter(({ sha }) => sha === commit));
	if (stage.by === "judge" && [...commits, ...same].some(own))
		throw new Error(
			`${quoted(caller.name)} submitted this commit or one of change ${n}, so another verifier must judge it`,
		);
	if (stage.by === "coordinator" && caller.name !== COORDINATOR)
		throw new Error(`Stage ${quoted(name)} is for the coordinator`);
	return stage;
}

/** Whether `answers` pass `stage`. Refuses any that leave an item out, or don't say why one failed or doesn't apply. */
export function passes({ name, items }: Stage, answers: readonly Answer[]): boolean {
	if (items === undefined) throw new Error(`Stage ${quoted(name)} has commands to run, no items to answer`);
	for (const item of items)
		if (answers.filter((one) => one.item === item).length !== 1)
			throw new Error(`Answer each item of stage ${quoted(name)} once, in its own words: ${quoted(item, 300)}`);
	const stray = answers.find(({ item }) => !items.includes(item));
	if (stray !== undefined) throw new Error(`Stage ${quoted(name)} has no item ${quoted(stray.item, 300)}`);
	const bare = answers.find(({ answer, note }) => answer !== "pass" && !note?.trim());
	if (bare !== undefined) throw new Error(`Say in note why it is ${bare.answer}: ${quoted(bare.item, 300)}`);
	return answers.every(({ answer }) => answer !== "fail");
}

/** Refuses a person's word on `commit` where the change doesn't wait for it: they saw another commit or stage. */
export function mayDecide(
	change: Change,
	now: Standing | undefined,
	name: string,
	commit: string,
	kind: Exclude<Evidence["kind"], "result">,
	named: readonly string[] = [],
): void {
	sameCommit(change, commit);
	const lost = now?.mayHaveRun ? now.lost.map(({ run }) => run) : [];
	if ((kind === "approved" || kind === "arrived") && JSON.stringify(lost) !== JSON.stringify(named))
		throw new Error(`Other runs of what change ${change.n} would do may have happened than were looked at`);
	const states = now?.cut?.arrived?.states ?? [];
	const arrived = now?.mayHaveRun === true && states.length > 0 && states.every((one) => one === "there");
	if (
		now?.stage.name !== name ||
		now.needs !== (kind === "goOn" ? "decision" : "approval") ||
		(kind === "arrived" && !arrived)
	)
		throw new Error(`Change ${change.n} doesn't wait for that at stage ${quoted(name)}`);
}

/** The open changes in the order they go: those others wait for, then the smallest; none before one it waits for. */
export function ordered(changes: readonly Change[]): Change[] {
	const open = changes.filter(isOpen);
	const needed = new Set(open.flatMap((change) => [...before(changes, change)]));
	const lines = ({ commits }: Change) => commits.at(-1)?.lines ?? Number.POSITIVE_INFINITY;
	const rank = (change: Change) => (needed.has(change.n) ? 0 : 1);
	// Two without a commit: Infinity minus itself is no number.
	const sorted = open.toSorted((a, b) => rank(a) - rank(b) || lines(a) - lines(b) || a.n - b.n);
	const placed = new Set<Change>();
	const place = (change: Change) => {
		if (placed.has(change)) return;
		for (const other of sorted) if (before(changes, change).has(other.n)) place(other);
		placed.add(change);
	};
	sorted.forEach(place);
	return [...placed];
}
