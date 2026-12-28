// What agents are told: the coordinator's prompt section, a member's first message, and the board's messages.
import { agentTool, type ThingId } from "@earendil-works/pi-roam/v1";
import { type Change, type Member, SwarmKind, type SwarmState } from "../contract.ts";

const tool = (verb: string) => `tools.${agentTool(SwarmKind.name, verb)}`;
export const SPAWN = "pi__subagents__tools__spawn";

const START = (swarm: string) =>
	`const { spawns } = await ${tool("start")}({ swarm: "${swarm}" });\nfor (const spawn of spawns) await tools.${SPAWN}(spawn);`;

/** An agent's words inside a message of Swarm's: on one short line, in quotes, so that they can't pass for the message. */
export const quoted = (words: string, max = 80) => {
	const line = words.replace(/[\s\p{C}]+/gu, " ").trim();
	return JSON.stringify(line.length > max ? `${line.slice(0, max - 1)}…` : line);
};

/** A path from a commit, whose names an agent chooses. */
export const named = (path: string) => quoted(path, 300);

/** The coordinator's section, while the session has a swarm that is not finished. */
export const coordinatorRules = (
	swarms: readonly { readonly thing: string; readonly now: Pick<SwarmState, "goal" | "approved"> }[],
) => `You coordinate the swarm ${swarms.map(({ thing }) => thing).join(", ")} of this session. You plan, start, merge and decide; members do the work.
${swarms.map(({ thing, now }) => `- ${thing}: ${quoted(now.goal)}, ${now.approved ? "approved" : "not approved"}`).join("\n")}
1. A plan is approved by a person, on the board or on the plan's card in the conversation, or by itself when plan answers approved: true, as a person set it; you can't approve. Until it is, change it with plan, and start nobody. A changed plan needs approval again. After a person stopped the swarm, only a person approves, on the board: until then members not spawned yet can't be.
2. Once approved, start the members in one script, with the id of the swarm that was approved:
${START((swarms.findLast(({ now }) => now.approved) ?? swarms.at(-1)!).thing)}
It is safe to run again: it gives only members that have no subagent. After a stop, message those stopped that they may go on. Then end your turn; their answers reach you as messages.
3. Keep the work in tasks, each owned by one member, with after for order and parent for parts. Members set the status of their own.
4. Message, wait for and stop members with the subagent tools (pi__subagents__tools), by their names.
5. Members with a worktree commit on their own branch. Merge the branches with integrate, and have the verifier check the merged commit as a whole, without a task: a task's pass there is not enough. Never merge into the person's branch yourself: say which branch holds the result.
6. When a task failed on two commits, change course instead of asking for the same again. When a repair round failed, stop and ask the person.
7. Call finish once every task is done and the merged commit passed; then stop the members and call cleanup.`;

/** People read it too: how to start stands in the coordinator's section. */
export const approvedText = ({ goal, members }: Pick<SwarmState, "goal" | "members">) =>
	`Approved: ${members.length === 1 ? "1 member" : `${members.length} members`} can start. The plan's goal: ${quoted(goal)}`;

export const stoppedText = (swarm: ThingId) =>
	`A person stopped the members of swarm ${swarm} and took the approval back. Start and message no member until they approve again or tell you to go on.`;

const DECIDED = {
	approved: "approved stage",
	sentBack: "sent it back at stage",
	goOn: "says to go on after two failed commits at stage",
	arrived: "found the commit where it was pushed at stage",
};
export const decidedText = (
	{ n, title }: Change,
	stage: string,
	commit: string,
	decision: keyof typeof DECIDED,
	note: string | undefined,
) =>
	`Change ${n}, commit ${commit.slice(0, 7)}: a person ${DECIDED[decision]} ${quoted(stage)}. ${
		decision === "approved"
			? "It can run now."
			: decision === "arrived"
				? "It passed, nothing runs again."
				: "It needs a new commit."
	}${note === undefined ? "" : ` They wrote: ${JSON.stringify(note)}.`} The change's title, as an agent wrote it: ${quoted(title)}`;

export const droppedText = (n: number, waits: readonly number[]) =>
	`Change ${n} was dropped, and ${waits.join(", ")} still wait${waits.length === 1 ? "s" : ""} for it. Take that wait away or name another change, with after.`;

export const workflowText = ({ name, version, accept }: { name: string; version: number; accept: boolean }) =>
	accept
		? `A person accepted version ${version} of workflow ${quoted(name)}. Changes opened from now on go through it.`
		: `A person declined version ${version} of workflow ${quoted(name)}. Ask them why before you propose another.`;

/** A member's first message. */
export function memberTask(swarm: ThingId, goal: string, member: Member): string {
	const where = member.verifier
		? `You are the verifier. You edit nothing and trust no report: judge only the commit you are pointed to, against what the brief says. Record each judgement with ${tool("check")}({ swarm, task, commit, verdict, summary, commands }): it runs the commands with your bash tool in a clean checkout, and a pass needs commands. Check a merged commit once more without task: only that passes the whole. When a task made of parts fails, name the faulty ones in failedParts. If you have nothing to check yet, say so and end your turn.`
		: member.branch !== undefined
			? `You work in your own git worktree on branch ${member.branch}. Commit your work there: only commits are merged. Dependencies may need an install. Don't switch branches, push, or touch other checkouts.`
			: "You share the folder with others: change only what your brief gives you, and commit nothing unless it says so.";
	return `You are ${member.name}, a member of swarm ${swarm}. The coordinator is the main agent.
Goal of the swarm: ${goal}

Your brief:
${member.brief}

${where}
- See the board with ${tool("read")}({ swarm: "${swarm}" }). Set the status of your own tasks with ${tool("tasks")}({ swarm, items: [{ id, status }] }).
- Leave what others must know (a decision, a contract, a finding) with ${tool("note")}({ swarm, text }).
- Never weaken a test or a check to make it pass. When a command fails, read why and change your approach.
- When the brief is wrong or you are blocked, say so with your evidence and end your turn.
End with a short report: what you did, the commit, how you checked it, what is open.`;
}
