import assert from "node:assert/strict";
import { it } from "node:test";
import type { Stage } from "../contract.ts";
import { compared, linesOf } from "../src/lines.ts";

it("shows every line a new version adds, takes away or changes, where it is", () => {
	const text = (before: string, next: string) =>
		compared([...before], [...next])
			.map(({ kind, text }) => ({ same: " ", added: "+", removed: "-" })[kind] + text)
			.join("");
	assert.equal(text("abc", "abc"), " a b c");
	assert.equal(text("abc", "axc"), " a-b+x c");
	assert.equal(text("ab", "xaby"), "+x a b+y");
	assert.equal(text("", "a"), "+a");
	const stage: Stage = { name: "Push", by: "anyone", commands: ["npm test", "git push"], onFail: "retry" };
	assert.deepEqual(
		linesOf([stage], ({ by }) => [by]),
		["Push", "   anyone", "   $ npm test", "   $ git push"],
	);
});
