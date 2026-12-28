// The task graph and the rules of checks, ported from pi-swarm: pure functions over the task list, which they change.
import { MAX_TASKS, type Task, type TaskItem, type Verdict } from "../contract.ts";
import { quoted } from "./prompts.ts";

const partsOf = (tasks: readonly Task[], id: string) => tasks.filter(({ parent }) => parent === id);

/**
 * The rules of `done`: a task is done only when the tasks it comes after and its parts are, and one with parts only
 * once a check of the whole passed after them. A new or reopened part takes that proof away. A task this write set to
 * done (`claimed`) that breaks a rule throws; any other is opened again.
 */
function settle(before: ReadonlyMap<string, Task>, tasks: readonly Task[], claimed: ReadonlySet<string>, now: number) {
	const byId = new Map(tasks.map((task) => [task.id, task]));
	const seen = new Set<string>();
	const visit = (task: Task) => {
		if (seen.has(task.id)) return;
		seen.add(task.id);
		const parts = partsOf(tasks, task.id);
		const waits = [...(task.after ?? []).map((id) => byId.get(id)!), ...parts];
		waits.forEach(visit);
		if (parts.some((part) => part.status !== "done" || before.get(part.id)?.parent !== task.id)) delete task.proven;
		const open = waits.filter(({ status }) => status !== "done").map(({ id }) => id);
		if (task.status === "done" && (open.length > 0 || (parts.length > 0 && !task.proven))) {
			if (claimed.has(task.id))
				throw new Error(
					open.length > 0
						? `Task ${task.id} can't be done before ${open.join(", ")}`
						: `Task ${task.id} has parts: it is done once a check of the merged whole passed with task: "${task.id}"`,
				);
			task.status = "open";
		}
		if (task.status !== "done") delete task.doneAt;
		else task.doneAt ??= now;
	};
	tasks.forEach(visit);
}

/** Refuses a link to no task, and a cycle through `after` and parts. */
function checkLinks(tasks: readonly Task[]): void {
	const byId = new Map(tasks.map((task) => [task.id, task]));
	for (const { id, after = [], parent } of tasks)
		for (const other of [...after, ...(parent === undefined ? [] : [parent])])
			if (other === id || !byId.has(other)) throw new Error(`Task ${id} names ${other}, which is not another task`);
	const state = new Map<string, "walking" | "done">();
	const walk = (id: string) => {
		if (state.get(id) === "done") return;
		if (state.get(id) === "walking") throw new Error(`Tasks wait for each other in a circle, through ${id}`);
		state.set(id, "walking");
		for (const other of byId.get(id)!.after ?? []) walk(other);
		for (const part of partsOf(tasks, id)) walk(part.id);
		state.set(id, "done");
	};
	for (const { id } of tasks) walk(id);
}

/** The task list with `items` added or changed. */
export function applyItems(
	current: readonly Task[],
	items: readonly TaskItem[],
	owners: readonly string[],
	now: number,
): Task[] {
	const tasks = current.map((task) => ({ ...task }));
	const claimed = new Set<string>();
	for (const { id, title, owner, status, after, parent } of items) {
		let task = tasks.find((other) => other.id === id);
		if (task === undefined) {
			if (title === undefined || owner === undefined) throw new Error(`New task ${id} needs a title and an owner`);
			task = { id, title, owner, status: "open" };
			tasks.push(task);
		}
		if (owner !== undefined && !owners.includes(owner))
			throw new Error(`${owner} can't own task ${id}: give one of ${owners.join(", ")}`);
		if (title !== undefined) task.title = title;
		if (owner !== undefined) task.owner = owner;
		if (after !== undefined) task.after = [...new Set(after)];
		if (parent === "") delete task.parent;
		else if (parent !== undefined) task.parent = parent;
		if (status !== undefined) task.status = status;
		if (status === "done") claimed.add(id);
	}
	if (tasks.length > MAX_TASKS) throw new Error(`A swarm holds at most ${MAX_TASKS} tasks`);
	checkLinks(tasks);
	settle(new Map(current.map((task) => [task.id, task])), tasks, claimed, now);
	return tasks;
}

export const failureText = ({ sha, by, command, exitCode, output, summary }: Verdict): string =>
	[
		`Commit ${sha.slice(0, 12)}, checked by ${quoted(by)}.`,
		...(command === undefined
			? []
			: [`${exitCode === null ? "Killed" : `Exit ${exitCode}`}: ${quoted(command, 2_000)}.`]),
		...(output ? [`Its output: ${JSON.stringify(output)}.`] : []),
		...(summary ? [`The checker wrote: ${JSON.stringify(summary)}.`] : []),
	].join(" ");

const failureList = (failures: readonly Verdict[]) =>
	failures.map((failure, index) => `${index + 1}. ${failureText(failure)}`).join("\n");

/** What a check of a task came to: why a pass doesn't prove the whole, and what the coordinator must hear. */
export type JudgedTask = { unproven?: string; notice?: string };

/**
 * Stores `verdict` on task `id`. Two failed commits since the last pass tell the coordinator to change course. A task
 * with finished parts gets one repair round instead: its first failure opens the parts named in `failedParts` again;
 * the next failed commit goes to the person. `since`: when the check began; `atHead`: it ran on the merged branch's
 * newest commit, or nothing is merged.
 */
export function judge(
	tasks: Task[],
	id: string,
	verdict: Verdict,
	{ since, atHead, failedParts = [] }: { since: number; atHead: boolean; failedParts?: readonly string[] },
	now: number,
): JudgedTask {
	const task = tasks.find((other) => other.id === id);
	if (task === undefined) throw new Error(`No task ${id}`);
	const parts = partsOf(tasks, id);
	const stray = failedParts.find((part) => !parts.some((other) => other.id === part));
	if (stray !== undefined) throw new Error(`${stray} is no part of task ${id}`);
	const before = new Map(tasks.map((other) => [other.id, { ...other }]));
	const finished =
		parts.length > 0 && parts.every(({ status, doneAt }) => status === "done" && (doneAt ?? 0) <= since);
	if (parts.length === 0) delete task.repair;
	const told: JudgedTask = {};
	task.verdict = verdict;
	if (verdict.pass) {
		delete task.failures;
		delete task.notice;
		if (parts.length > 0 && !finished) told.unproven = "its parts were not all done when the check began";
		else if (parts.length > 0 && !atHead) told.unproven = "the commit is not the newest of the merged branch";
		else if (parts.length > 0) {
			task.proven = true;
			delete task.repair;
		}
	} else {
		delete task.proven;
		const counted = task.failures ?? [];
		const isNew = counted.length < 2 && !counted.some(({ sha }) => sha === verdict.sha);
		const failures = isNew ? [...counted, verdict] : counted;
		task.failures = failures;
		if (isNew && failures.length === 2)
			told.notice = `Task ${quoted(id)} (${task.owner}) failed its check on two commits since its last pass. Change course: split the task, give it to another member, or fix its brief.\n${failureList(failures)}`;
		if (finished || task.repair !== undefined) {
			delete told.notice;
			const notice = repair(task, parts, verdict, finished, failedParts);
			if (notice !== undefined) told.notice = notice;
		}
		if (told.notice !== undefined) task.notice = told.notice;
	}
	settle(before, tasks, new Set(), now);
	return told;
}

function repair(
	task: Task,
	parts: readonly Task[],
	verdict: Verdict,
	finished: boolean,
	failedParts: readonly string[],
): string | undefined {
	if (task.repair !== undefined) {
		if (!finished || task.repair.reported || task.repair.failure.sha === verdict.sha) return undefined;
		task.repair = { ...task.repair, reported: true };
		return `Task ${quoted(task.id)} failed again after its one repair round. Stop work on it and ask the person how to go on.\n${failureList([task.repair.failure, verdict])}`;
	}
	const back = parts.filter(({ id }) => failedParts.includes(id));
	if (back.length === 0)
		return `Task ${quoted(task.id)} failed with all its parts done. Find the faulty ones among ${parts.map(({ id }) => quoted(id)).join(", ")}, then record the check again as a fail with failedParts naming them.\n${failureText(verdict)}`;
	for (const part of back) part.status = "open";
	task.repair = { failure: verdict };
	return `Task ${quoted(task.id)} failed as a whole, so ${back.map(({ id, owner }) => `${quoted(id)} (${owner})`).join(", ")} went back to open: the one repair round. Send each owner this failure.\n${failureText(verdict)}`;
}
