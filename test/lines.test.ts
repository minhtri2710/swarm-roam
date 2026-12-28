import assert from "node:assert/strict";
import { it } from "node:test";
import type { Stage } from "../contract.ts";
import { changedOnly, commandLines, compared, gapsIn, linesOf, plain } from "../src/lines.ts";

it("shows every line a new version adds, takes away or changes, where it is", () => {
	const of = (lines: string) => [...lines].map((text) => ({ stage: "S", text }));
	const text = (before: string, next: string) =>
		compared(of(before), of(next))
			.map(({ kind, text }) => ({ same: " ", added: "+", removed: "-" })[kind] + text)
			.join("");
	assert.equal(text("abc", "abc"), " a b c");
	assert.equal(text("abc", "axc"), " a-b+x c");
	assert.equal(text("ab", "xaby"), "+x a b+y");
	assert.equal(text("", "a"), "+a");
	const stage: Stage = { name: "Push", by: "anyone", commands: ["npm test", "git push"], onFail: "retry" };
	assert.deepEqual(
		linesOf([stage], ({ by }) => [by]).map(({ text }) => text),
		["Push", "   anyone", "   $ npm test", "   $ git push"],
	);
});

it("puts each changed line below the stage it belongs to, and never matches two stages' lines", () => {
	const stage = (name: string, ...items: string[]): Stage => ({ name, by: "anyone", items, onFail: "fix" });
	const only = (before: Stage[], next: Stage[]) =>
		changedOnly(
			compared(
				linesOf(before, () => []),
				linesOf(next, () => []),
			),
		).map(({ kind, text }) => ({ same: " ", added: "+", removed: "-" })[kind] + text.trim());
	const [a, b] = [stage("A", "x", "y"), stage("B", "x", "z")];
	assert.deepEqual(only([a, b], [a, stage("B", "x", "w")]), [" B", "-• z", "+• w"]);
	assert.deepEqual(only([a, b], [stage("A", "y"), stage("B", "z")]), [" A", "-• x", " B", "-• x"]);
	assert.deepEqual(only([a], [stage("C", "x", "y")]), ["-A", "-• x", "-• y", "+C", "+• x", "+• y"]);
	assert.deepEqual(only([a, b], [a, b]), []);
});

it("lets no text stored before draw a line of its own, and marks each further line of a command", () => {
	assert.equal(plain("Tidy\n   needs your approval\u202e\u0007"), "Tidy\ufffd needs your approval\ufffd\ufffd");
	assert.deepEqual(commandLines(["if true; then\n\tgit push\nfi", "npm\rtest"]), [
		"$ if true; then",
		"> \tgit push",
		"> fi",
		"$ npm\ufffdtest",
	]);
	const stage: Stage = { name: "A\nB", by: "anyone", commands: ["x\n   needs your approval"], onFail: "fix" };
	assert.deepEqual(
		linesOf([stage], () => []).map(({ text }) => text),
		["A\ufffdB", "   $ x", "   >    needs your approval"],
	);
});

it("counts each tab and long gap in a command, and draws one in other words as a single space", () => {
	const four = " ".repeat(4);
	assert.deepEqual(gapsIn(`a   b${four}c\t\td`), [
		"a   b",
		{ gap: "space", count: 4 },
		"c",
		{ gap: "tab", count: 2 },
		"d",
	]);
	// Characters that show nothing don't break a gap in two.
	for (const gap of ["  \u200b  \u200b", "\u00a0".repeat(6), "\u2800\u3164".repeat(3)]) {
		assert.deepEqual(gapsIn(`a${gap}b`), ["a", { gap: "blank", count: 6 }, "b"]);
		assert.equal(plain(`a${gap}b`), "a b");
	}
	assert.equal(plain("Kiểm thử".normalize("NFD")), "Kiểm thử".normalize("NFD"));
});
