// A workflow as lines a person reads, and what another version of it adds and takes away.
import type { Stage } from "../contract.ts";

/** What could draw a line of its own on the page, or turn the text around it. */
const ODD = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;
export const isOneLine = (text: string) => text.search(ODD) === -1;

/** `text` of an agent as one line, also one stored before such a text was refused: what was odd in it is seen. */
export const plain = (text: string) => text.replace(ODD, "\ufffd").replace(/\s+/g, " ");
/** Each command with its further lines, which are marked as a shell marks them. */
export const commandLines = (commands: readonly string[]): string[] =>
	commands.flatMap((command) =>
		command
			.split("\n")
			.map((line, at) => (at === 0 ? "$ " : "> ") + line.replace(ODD, (odd) => (odd === "\t" ? odd : "\ufffd"))),
	);

/** `stage`: whose line it is. */
type Words = { readonly stage: string; readonly text: string };
export type Line = Words & { readonly kind: "same" | "added" | "removed" };

/** The lines of `next`, with those only `before` has where they were: the longest common part stays. Two stages share none. */
export function compared(before: readonly Words[], next: readonly Words[]): Line[] {
	const alike = (i: number, j: number) => before[i]!.stage === next[j]!.stage && before[i]!.text === next[j]!.text;
	const common = Array.from({ length: before.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
	for (let i = before.length - 1; i >= 0; i--)
		for (let j = next.length - 1; j >= 0; j--)
			common[i]![j] = alike(i, j) ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
	const lines: Line[] = [];
	let [i, j] = [0, 0];
	while (i < before.length || j < next.length) {
		if (i < before.length && j < next.length && alike(i, j)) {
			lines.push({ kind: "same", ...next[j++]! });
			i++;
		} else if (i < before.length && (j === next.length || common[i + 1]![j]! >= common[i]![j + 1]!))
			lines.push({ kind: "removed", ...before[i++]! });
		else lines.push({ kind: "added", ...next[j++]! });
	}
	return lines;
}

/** Only those that differ, each below its stage's name. */
export function changedOnly(lines: readonly Line[]): Line[] {
	const changed: Line[] = [];
	for (const line of lines) {
		if (line.kind === "same") continue;
		const { stage, text } = line;
		if (text !== stage && changed.at(-1)?.stage !== stage) changed.push({ kind: "same", stage, text: stage });
		changed.push(line);
	}
	return changed;
}

/** Each stage's name, then its rules in `words`, its items and its commands. */
export const linesOf = (stages: readonly Stage[], words: (stage: Stage) => readonly string[]): Words[] =>
	stages.flatMap((stage) =>
		[
			plain(stage.name),
			...words(stage).map((line) => `   ${line}`),
			...(stage.items ?? []).map((item) => `   • ${plain(item)}`),
			...commandLines(stage.commands ?? []).map((line) => `   ${line}`),
		].map((text) => ({ stage: plain(stage.name), text })),
	);
