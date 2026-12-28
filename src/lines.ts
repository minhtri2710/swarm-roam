// A workflow as lines a person reads, and what another version of it adds and takes away.
import type { Stage } from "../contract.ts";

/** What could draw a line of its own on the page, or turn the text around it. */
const ODD = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;
export const isOneLine = (text: string) => text.search(ODD) === -1;

/** What nobody sees in a name, so that two could look the same, or that looks like a space and is another. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;
const KINDS: readonly (readonly [RegExp, string])[] = [
	[/[\n\r\u0085\u2028\u2029]/, "a line break"],
	[/\p{Cc}/u, "a control character"],
	[/\p{Zs}/u, "a space other than the usual one"],
	[/\u200b/, "a zero-width space"],
	[/\u200c/, "a zero-width non-joiner"],
	[/\u200d/, "a zero-width joiner"],
	[/\u2060/, "a word joiner"],
	[/\ufeff/, "a zero-width no-break space"],
	[/\u00ad/, "a soft hyphen"],
	[/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/, "a character that changes the direction of text"],
	[/[\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/u, "a variation selector"],
	[/\p{Cf}/u, "an invisible format character"],
];
/** The first such character in `text`, in words, or a space where nobody sees it. */
export function unseen(text: string): string | undefined {
	const odd = UNSEEN.exec(text)?.[0];
	if (odd !== undefined) {
		const kind = KINDS.find(([of]) => of.test(odd))?.[1] ?? "an invisible character";
		return `${kind} (U+${odd.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`;
	}
	if (text !== text.trim()) return "a space at its start or end";
	return text.includes("  ") ? "more than one space in a row" : undefined;
}

/** `text` of an agent as one line, also one stored before such a text was refused: what was odd in it is seen. */
export const plain = (text: string) =>
	text
		.replace(ODD, "\ufffd")
		.replace(/[\s\u115f\u1160\u2800\u3164\uffa0][\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*/gu, " ");

/** A tab, or a gap that could push what follows to a line of its own. */
const GAP = /(\t+|[\p{Zs}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]{4,})/u;
type Gap = { readonly gap: "tab" | "space" | "blank"; readonly count: number };
/** `text` with each such gap counted. */
export const gapsIn = (text: string): (string | Gap)[] =>
	text.split(GAP).map((part, at) => {
		if (at % 2 === 0) return part;
		return { gap: part[0] === "\t" ? "tab" : /^ +$/.test(part) ? "space" : "blank", count: [...part].length };
	});

/** Each command with its further lines, which are marked as a shell marks them. */
export const commandLines = (commands: readonly string[]): string[] =>
	commands.flatMap((command) =>
		command
			.split("\n")
			.map((line, at) => (at === 0 ? "$ " : "> ") + line.replace(ODD, (odd) => (odd === "\t" ? odd : "\ufffd"))),
	);

/** `stage`: whose line it is. `own`: where an agent's words begin in it; none in a rule. */
type Words = { readonly stage: string; readonly text: string; readonly own?: number };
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
		if (text !== stage && changed.at(-1)?.stage !== stage) changed.push({ kind: "same", stage, text: stage, own: 0 });
		changed.push(line);
	}
	return changed;
}

/** Each stage's name, then its rules in `words`, its items and its commands. */
export const linesOf = (stages: readonly Stage[], words: (stage: Stage) => readonly string[]): Words[] =>
	stages.flatMap((stage) =>
		[
			{ text: plain(stage.name), own: 0 },
			...words(stage).map((line) => ({ text: `   ${line}` })),
			...(stage.items ?? []).map((item) => ({ text: `   • ${plain(item)}`, own: 5 })),
			...commandLines(stage.commands ?? []).map((line) => ({ text: `   ${line}`, own: 5 })),
		].map((line) => ({ stage: plain(stage.name), ...line })),
	);
