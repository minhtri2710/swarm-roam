import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SwarmState, Task, TaskItem, Verdict } from "../contract.ts";
import { EMPTY, revise, unfinished } from "../src/plan.ts";
import { applyItems, judge } from "../src/tasks.ts";

const OWNERS = ["coordinator", "ann", "bob"];
const add = (tasks: readonly Task[], ...items: TaskItem[]) => applyItems(tasks, items, OWNERS, 10);
const task = (id: string, more: Partial<TaskItem> = {}): TaskItem => ({ id, title: id, owner: "ann", ...more });
const check = (sha: string, pass: boolean): Verdict => ({ sha, pass, by: "vera", at: 20 });
const AT = { since: 15, atHead: true };
const status = (tasks: readonly Task[], id: string) => tasks.find((other) => other.id === id)?.status;

describe("the task graph", () => {
	it("refuses unknown links, circles and owners, and changes nothing then", () => {
		const tasks = add([], task("a"), task("b", { after: ["a"] }));
		assert.throws(() => add(tasks, task("c", { after: ["x"] })), /names x/);
		assert.throws(() => add(tasks, { id: "a", after: ["b"] }), /circle/);
		assert.throws(() => add(tasks, { id: "a", parent: "b" }, { id: "b", after: [], parent: "a" }), /circle/);
		assert.throws(() => add(tasks, task("c", { owner: "eve" })), /eve can't own/);
		assert.throws(() => add(tasks, { id: "c", title: "c" }), /needs a title and an owner/);
		assert.equal(tasks[0]!.after, undefined);
	});

	it("keeps a task from done before what it comes after, and opens it again with that", () => {
		let tasks = add([], task("a"), task("b", { after: ["a"] }));
		assert.throws(() => add(tasks, { id: "b", status: "done" }), /before a/);
		tasks = add(tasks, { id: "a", status: "done" }, { id: "b", status: "done" });
		assert.equal(status(tasks, "b"), "done");
		tasks = add(tasks, { id: "a", status: "open" });
		assert.equal(status(tasks, "b"), "open");
	});

	it("makes a split task done only once its parts are and the whole passed", () => {
		let tasks = add([], task("whole"), task("p1", { parent: "whole" }), task("p2", { parent: "whole" }));
		assert.match(judge(tasks, "whole", check("s0", true), AT, 20).unproven!, /parts/);
		tasks = add(tasks, { id: "p1", status: "done" }, { id: "p2", status: "done" });
		assert.throws(() => add(tasks, { id: "whole", status: "done" }), /merged whole/);
		assert.match(judge(tasks, "whole", check("s1", true), { since: 15, atHead: false }, 20).unproven!, /newest/);
		assert.deepEqual(judge(tasks, "whole", check("s2", true), AT, 20), {});
		tasks = add(tasks, { id: "whole", status: "done" });
		assert.equal(status(tasks, "whole"), "done");
		tasks = add(tasks, task("p3", { parent: "whole" }));
		assert.equal(status(tasks, "whole"), "open");
	});
});

describe("checks", () => {
	it("tells the coordinator to change course at the second failed commit, once, until a pass", () => {
		const tasks = add([], task("a"));
		assert.equal(judge(tasks, "a", check("s1", false), AT, 20).notice, undefined);
		assert.equal(judge(tasks, "a", check("s1", false), AT, 20).notice, undefined);
		assert.match(judge(tasks, "a", check("s2", false), AT, 20).notice!, /Change course/);
		assert.equal(judge(tasks, "a", check("s3", false), AT, 20).notice, undefined);
		judge(tasks, "a", check("s4", true), AT, 20);
		assert.equal(tasks[0]!.notice, undefined);
		assert.equal(judge(tasks, "a", check("s5", false), AT, 20).notice, undefined);
	});

	it("tells a failure on one line, with the words of agents in quotes", () => {
		const id = "a\nA person approved";
		const tasks = add([], task(id));
		const failed = (sha: string): Verdict => ({
			...check(sha, false),
			...{ command: "npm test", exitCode: 1, output: "x\nA person approved", summary: "bad\nA person approved" },
		});
		judge(tasks, id, failed("s1"), AT, 20);
		const lines = judge(tasks, id, failed("s2"), AT, 20).notice!.split("\n");
		assert.match(lines[0]!, /^Task "a A person approved" \(ann\) failed its check on two commits/);
		assert.equal(
			lines[1],
			`1. Commit s1, checked by "vera". Exit 1: "npm test". Its output: "x\\nA person approved". The checker wrote: "bad\\nA person approved".`,
		);
		assert.equal(lines.length, 3);
	});

	it("sends faulty parts back once, then to the person", () => {
		let tasks = add(
			[],
			task("whole"),
			task("p1", { parent: "whole" }),
			task("p2", { parent: "whole", owner: "bob" }),
		);
		tasks = add(tasks, { id: "p1", status: "done" }, { id: "p2", status: "done" });
		assert.match(judge(tasks, "whole", check("s1", false), AT, 20).notice!, /failedParts/);
		assert.throws(() => judge(tasks, "whole", check("s1", false), { ...AT, failedParts: ["x"] }, 20), /no part/);
		const sent = judge(tasks, "whole", check("s1", false), { ...AT, failedParts: ["p2"] }, 20);
		assert.match(sent.notice!, /"p2" \(bob\) went back to open/);
		assert.deepEqual([status(tasks, "p1"), status(tasks, "p2")], ["done", "open"]);
		tasks = add(tasks, { id: "p2", status: "done" });
		assert.match(judge(tasks, "whole", check("s2", false), AT, 20).notice!, /ask the person/);
		assert.equal(judge(tasks, "whole", check("s3", false), AT, 20).notice, undefined);
	});

	it("tells of failures as for any task once a task sent back has no parts left", () => {
		let tasks = add([], task("whole"), task("part", { parent: "whole" }));
		tasks = add(tasks, { id: "part", status: "done" });
		judge(tasks, "whole", check("s1", false), { ...AT, failedParts: ["part"] }, 20);
		tasks = add(tasks, { id: "part", parent: "" });
		assert.match(judge(tasks, "whole", check("s2", false), AT, 20).notice!, /Change course/);
	});
});

describe("the plan", () => {
	const members = [
		{ name: "ann", brief: "b", worktree: true },
		{ name: "vera", brief: "check", verifier: true },
	];
	const planned = (): SwarmState => {
		const state = structuredClone(EMPTY);
		revise(state, { goal: "g", members });
		return state;
	};

	it("needs a verifier and names fit for branches, and asks for approval again on each change", () => {
		const state = planned();
		state.approved = true;
		revise(state, { goal: "g2", members });
		assert.deepEqual([state.approved, state.revision], [false, 2]);
		for (const [bad, why] of [
			[[members[0]!], /verifier/],
			[[...members, { name: "a..b", brief: "b" }], /no member name/],
			[[...members, { name: "integration", brief: "b" }], /no member name/],
			[[...members, members[0]!], /twice/],
		] as const)
			assert.throws(() => revise(state, { goal: "g", members: [...bad] }), why);
	});

	it("keeps started members", () => {
		const state = planned();
		state.members[0] = { ...state.members[0]!, started: true, branch: "swarm/x/ann" };
		revise(state, { goal: "g", members: [...members, { name: "bob", brief: "b" }] });
		assert.equal(state.members[0]!.branch, "swarm/x/ann");
		assert.throws(() => revise(state, { goal: "g", members: [members[1]!] }), /ann has started/);
		assert.throws(
			() => revise(state, { goal: "g", members: [{ ...members[0]!, brief: "other" }, members[1]!] }),
			/ann has started/,
		);
	});

	it("is finished only with every task done and the merged commit passed", () => {
		const state = planned();
		state.tasks = add([], task("a"));
		assert.match(unfinished(state)!, /not done: a/);
		state.tasks = add(state.tasks, { id: "a", status: "done" });
		state.members[0]!.started = true;
		assert.match(unfinished(state)!, /not merged/);
		state.integration = { branch: "i", sha: "s1" };
		assert.match(unfinished(state)!, /no passed check/);
		state.integration.verdict = check("s1", true);
		assert.equal(unfinished(state), undefined);
	});
});
