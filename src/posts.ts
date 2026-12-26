// The board's posts: what members write and what the server itself says happened, in one capped list.
import {
	COORDINATOR,
	MAX_NOTES,
	type SwarmState,
	type SwarmStateV1,
	type SwarmStateV2,
	type Verdict,
} from "../contract.ts";

/** Adds a post. Nobody posts to themselves. */
export function post(state: SwarmState, by: string, to: readonly string[], text: string): void {
	const n = (state.notes.at(-1)?.n ?? 0) + 1;
	const note = { n, by, to: to.filter((name) => name !== by), at: Date.now(), text };
	state.notes = [...state.notes, note].slice(-MAX_NOTES);
}

/** The members a text names with @, the coordinator among them. */
export const named = (members: SwarmState["members"], text: string): string[] =>
	[COORDINATOR, ...members.map(({ name }) => name)].filter((name) =>
		new RegExp(`(?<![\\w@.-])@${name}(?!-?\\w)`, "i").test(text),
	);

export function checkText(what: string, { pass, sha, summary, command }: Verdict): string {
	const result = `Check of ${what} ${pass ? "passed" : "failed"} at ${sha.slice(0, 7)}`;
	const why = summary ?? (command === undefined ? undefined : `$ ${command}`);
	return why === undefined ? result : `${result}: ${why}`;
}

/** A state of version 1: its notes get their numbers and recipients. */
export const migrated = (old: SwarmStateV1): SwarmStateV2 => ({
	...old,
	notes: old.notes.map((note, index) => ({
		...note,
		n: index + 1,
		to: named(old.members, note.text).filter((name) => name !== note.by),
	})),
});
