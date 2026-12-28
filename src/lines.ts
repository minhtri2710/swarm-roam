// A workflow as lines a person reads, and what another version of it adds and takes away.
import type { Stage } from "../contract.ts";

export type Line = { readonly kind: "same" | "added" | "removed"; readonly text: string };

/** The lines of `next`, with those only `before` has where they were: the longest common part stays. */
export function compared(before: readonly string[], next: readonly string[]): Line[] {
	const common = Array.from({ length: before.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
	for (let i = before.length - 1; i >= 0; i--)
		for (let j = next.length - 1; j >= 0; j--)
			common[i]![j] =
				before[i] === next[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
	const lines: Line[] = [];
	let [i, j] = [0, 0];
	while (i < before.length || j < next.length) {
		if (i < before.length && j < next.length && before[i] === next[j]) {
			lines.push({ kind: "same", text: next[j++]! });
			i++;
		} else if (i < before.length && (j === next.length || common[i + 1]![j]! >= common[i]![j + 1]!))
			lines.push({ kind: "removed", text: before[i++]! });
		else lines.push({ kind: "added", text: next[j++]! });
	}
	return lines;
}

/** Each stage's name, then its rules in `words`, its items and its commands. */
export const linesOf = (stages: readonly Stage[], words: (stage: Stage) => readonly string[]): string[] =>
	stages.flatMap((stage) => [
		stage.name,
		...words(stage).map((line) => `   ${line}`),
		...(stage.items ?? []).map((item) => `   • ${item}`),
		...(stage.commands ?? []).map((command) => `   $ ${command}`),
	]);
