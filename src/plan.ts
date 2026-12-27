// The rules of the plan: pure functions over the swarm's state.
import { COORDINATOR, type Member, type Plan, type PlanMember, type SwarmState } from "../contract.ts";

export const EMPTY: SwarmState = { revision: 0, goal: "", members: [], approved: false, tasks: [], notes: [] };

/** A name is also a branch, a folder and a subagent's name. */
const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const RESERVED = [COORDINATOR, "main", "integration"];

export const planned = ({ name, brief, model, level, worktree, verifier }: PlanMember): PlanMember => ({
	name,
	brief,
	...(model === undefined ? {} : { model }),
	...(level === undefined ? {} : { level }),
	...(worktree ? { worktree } : {}),
	...(verifier ? { verifier } : {}),
});

/** Replaces the plan, which then needs approval again. Members already started stay as they are. */
export function revise(state: SwarmState, { goal, members }: Plan): void {
	if (state.finished !== undefined) throw new Error("This swarm is finished: plan a new one");
	const names = new Set<string>();
	for (const { name, worktree, verifier } of members) {
		if (!NAME.test(name) || RESERVED.includes(name))
			throw new Error(
				`${name} is no member name: lowercase letters, digits and single -, not ${RESERVED.join(", ")}`,
			);
		if (names.has(name)) throw new Error(`Member ${name} is named twice`);
		if (verifier && worktree) throw new Error(`Verifier ${name} edits nothing, so it gets no worktree`);
		names.add(name);
	}
	if (!members.some(({ verifier }) => verifier))
		throw new Error("The plan needs a verifier: a member with verifier: true");
	const next: Member[] = members.map((member) => {
		const known = state.members.find(({ name, started }) => started && name === member.name);
		if (known === undefined) return planned(member);
		if (JSON.stringify(planned(known)) !== JSON.stringify(planned(member)))
			throw new Error(`Member ${member.name} has started: message it instead of changing its plan`);
		return known;
	});
	const dropped = state.members.find(({ name, started }) => started && !names.has(name));
	if (dropped !== undefined) throw new Error(`Member ${dropped.name} has started: keep it in the plan`);
	for (const task of state.tasks) if (task.owner !== COORDINATOR && !names.has(task.owner)) task.owner = COORDINATOR;
	state.goal = goal;
	state.members = next;
	state.approved = false;
	state.revision += 1;
}

/**
 * As `revise`, but approved without a person. Not where one stopped the swarm or edited its plan since: then the
 * approval is theirs to give. The first revision is the plan just made.
 */
export function reviseAuto(state: SwarmState, plan: Plan): void {
	const approved = state.approved || state.revision <= 1;
	revise(state, plan);
	state.approved = approved;
}

/** Why the swarm can't be finished yet; undefined when it can. */
export function unfinished(state: SwarmState): string | undefined {
	const open = state.tasks.filter(({ status }) => status !== "done").map(({ id }) => id);
	if (open.length > 0) return `These tasks are not done: ${open.join(", ")}`;
	if (state.members.every(({ started, worktree }) => !started || !worktree)) return undefined;
	if (state.integration === undefined) return "The members' branches are not merged: call integrate";
	if (!state.integration.verdict?.pass)
		return `The merged commit ${state.integration.sha.slice(0, 12)} has no passed check of its own: the verifier must check it without a task`;
	return undefined;
}
