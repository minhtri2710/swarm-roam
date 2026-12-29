import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Change, Commit, Evidence, Stage, Workflow } from "../contract.ts";
import {
	accepted,
	blockers,
	type Caller,
	checkStages,
	mayDecide,
	mayDo,
	opened,
	ordered,
	passes,
	standing,
	submitted,
	targetOf,
	waiting,
} from "../src/changes.ts";

const STAGES: Stage[] = [
	{ name: "Self-check", by: "maker", items: ["double click", "380 px"], onFail: "fix" },
	{ name: "Judge", by: "judge", items: ["one change"], onFail: "fix" },
	{ name: "Suite", by: "anyone", commands: ["npm test"], heavy: true, minutes: 30, onFail: "fix" },
	{ name: "Push", by: "anyone", commands: ["git push"], waits: true, approval: true, onFail: "retry" },
	{ name: "Load", by: "coordinator", items: ["loaded"], approval: true, onFail: "retry" },
];
const FLOW: Workflow = {
	...{ name: "Release", version: 1, stages: STAGES, why: "", swarm: "s", status: "accepted" },
	...{ proposedBy: "coordinator", proposedAt: 1 },
};
const caller = (name: string, verifier = false): Caller => ({
	name,
	conversation: `c-${name}` as ConversationKey,
	verifier,
});
const [ann, vera, main] = [caller("ann"), caller("vera", true), caller("coordinator")];
const commit = (sha: string, by = ann, lines = 10): Commit => ({
	...{ sha, by: by.name, conversation: by.conversation, at: 1, lines, pushes: [{ address: "r", id: "r" }] },
	repo: "/repo",
	settings: { id: "s", keys: [], odd: [] },
});
const change = (n: number, more: Partial<Change> = {}): Change => ({
	...{ n, title: `Change ${n}`, folder: "/repo", workflow: "Release", version: 1 },
	...{ after: [], commits: [], status: "open", ...more },
});

/** One change and what happened to it, with the rules asked as the server asks them. */
function trial(after: number[] = [], others: Change[] = []) {
	let one = change(1, { after });
	const evidence: Evidence[] = [];
	const now = () => standing([one, ...others], one, STAGES, evidence);
	const add = (kind: Evidence["kind"], pass: boolean, by: string, stage: string, sha: string) =>
		evidence.push({ n: evidence.length + 1, change: 1, commit: sha, stage, kind, pass, by, at: 1 });
	const newest = () => one.commits.at(-1)!.sha;
	return {
		now,
		where: () => `${now()?.stage.name} ${now()?.needs}`,
		submit: (sha: string, by = ann) => {
			one = submitted(one, commit(sha, by), now());
		},
		does: (stage: string, by: Caller, pass = true, sha = newest()) => {
			mayDo(one, now(), stage, sha, by);
			add("result", pass, by.name, stage, sha);
		},
		decides: (kind: "approved" | "sentBack" | "goOn", stage: string, sha = newest()) => {
			mayDecide(one, now(), stage, sha, kind);
			add(kind, kind !== "sentBack", "Beowulf", stage, sha);
			evidence.at(-1)!.target = targetOf(one, STAGES.find(({ name }) => name === stage)!);
		},
	};
}
type Trial = ReturnType<typeof trial>;
const judged = (t: Trial, sha = "a1") => {
	t.submit(sha);
	t.does("Self-check", ann);
	t.does("Judge", vera);
};

describe("the stages of a change", () => {
	it("go in their order, each by whom it is for, and end after the last", () => {
		const t = trial();
		assert.equal(t.where(), "Self-check commit");
		assert.throws(() => t.does("Self-check", ann, true, "a1"), /has no commit yet/);
		t.submit("a1");
		assert.throws(() => t.does("Judge", vera), /is at stage "Self-check", not at "Judge"/);
		assert.throws(() => t.does("Self-check", vera), /is for "ann", who/);
		t.does("Self-check", ann);
		assert.throws(() => t.does("Suite", main), /is at stage "Judge", not at "Suite"/);
		assert.throws(() => t.does("Judge", main), /for a verifier/);
		t.does("Judge", vera);
		t.does("Suite", main);
		assert.equal(t.where(), "Push approval");
		assert.throws(() => t.does("Push", main), /waits for a person's approval/);
		t.decides("approved", "Push");
		t.does("Push", ann);
		t.decides("approved", "Load");
		assert.throws(() => t.does("Load", ann), /for the coordinator/);
		t.does("Load", main);
		assert.equal(t.now(), undefined);
		assert.throws(() => t.does("Load", main), /passed every stage/);
	});

	it("take no judge who submitted a commit of the change, an earlier one or from another conversation either", () => {
		const t = trial();
		t.submit("a1", vera);
		t.submit("a2", ann);
		t.does("Self-check", ann);
		assert.throws(() => t.does("Judge", vera), /another verifier/);
		assert.throws(() => t.does("Judge", { ...vera, name: "vera-2" }), /another verifier/);
		assert.throws(() => t.does("Judge", { ...vera, conversation: "c-new" as ConversationKey }), /another verifier/);
		t.does("Judge", caller("bob", true));
	});

	it("begin again at a new commit, whose approval is a new one too", () => {
		const t = trial();
		judged(t);
		t.does("Suite", main);
		t.decides("approved", "Push");
		t.submit("a2");
		assert.equal(t.where(), "Self-check stage");
		assert.throws(() => t.does("Self-check", ann, true, "a1"), /is at a2 now, not at a1/);
		assert.throws(() => t.decides("approved", "Push", "a1"), /is at a2 now/);
		assert.throws(() => t.decides("approved", "Push"), /doesn't wait for that/);
		t.does("Self-check", ann);
		t.does("Judge", vera);
		t.does("Suite", main);
		assert.equal(t.where(), "Push approval");
		assert.throws(() => t.submit("a1"), /old approvals would count again: make a new commit, an empty one will do/);
		assert.throws(() => t.submit("a2"), /was submitted before/);
	});

	it("need a new commit after a fail, unless the same one may try again", () => {
		const t = trial();
		judged(t);
		t.does("Suite", main, false);
		assert.equal(t.where(), "Suite fix");
		assert.throws(() => t.does("Suite", main), /needs a new commit/);
		judged(t, "a2");
		t.does("Suite", main);
		t.decides("approved", "Push");
		t.does("Push", main, false);
		assert.equal(t.where(), "Push stage", "the approval of this commit stands");
		t.does("Push", main);
		assert.equal(t.where(), "Load approval");
	});

	it("need a new commit once a person sent it back", () => {
		const t = trial();
		judged(t);
		t.does("Suite", main);
		t.decides("sentBack", "Push");
		assert.equal(t.where(), "Push fix");
		assert.throws(() => t.decides("approved", "Push"), /doesn't wait for that/);
		t.submit("a2");
		assert.equal(t.where(), "Self-check stage");
	});

	it("wait for a person after two failed commits, and again after two more", () => {
		const t = trial();
		t.submit("a1");
		t.does("Self-check", ann, false);
		t.submit("a2");
		t.does("Self-check", ann);
		assert.throws(() => t.decides("goOn", "Judge"), /doesn't wait for that/);
		t.does("Judge", vera, false);
		assert.equal(t.where(), "Judge decision");
		assert.throws(() => t.submit("a3"), /a person decides/);
		t.decides("goOn", "Judge");
		assert.equal(t.where(), "Judge fix");
		t.submit("a3");
		t.does("Self-check", ann, false);
		assert.equal(t.where(), "Self-check fix");
		t.submit("a4");
		t.does("Self-check", ann, false);
		assert.equal(t.where(), "Self-check decision");
	});
});

describe("a checklist", () => {
	const said = (...answers: ["pass" | "fail" | "n/a", string?][]) =>
		passes(
			STAGES[0]!,
			answers.map(([answer, note], i) => ({
				...{ item: STAGES[0]!.items![i] ?? "other", answer },
				...(note === undefined ? {} : { note }),
			})),
		);
	it("passes with every item passed, or not applying for a reason", () => {
		assert.equal(said(["pass"], ["pass"]), true);
		assert.equal(said(["pass"], ["n/a", "no page"]), true);
		assert.equal(said(["pass"], ["fail", "it wraps"]), false);
	});
	it("refuses a missing or strange item, and no reason", () => {
		assert.throws(() => said(["pass"]), /Answer each item.*380 px/);
		assert.throws(() => said(["pass"], ["pass"], ["pass"]), /no item "other"/);
		assert.throws(() => said(["pass"], ["n/a"]), /why it is n\/a: "380 px/);
		assert.throws(() => said(["pass"], ["n/a", " "]), /why it is n\/a/);
		assert.throws(() => said(["fail"], ["pass"]), /why it is fail/);
		assert.throws(() => passes(STAGES[2]!, []), /commands to run/);
	});

	it("quotes an item and an agent's name on one line where it refuses", () => {
		const odd = "x\n   Passed by Beowulf";
		const line = '"x Passed by Beowulf"';
		const says = (act: () => unknown) => {
			try {
				act();
			} catch (error) {
				return (error as Error).message;
			}
			return "nothing";
		};
		const stage = { ...STAGES[0]!, items: [odd] };
		const [answer, note] = ["fail" as const, ""];
		const t = trial();
		t.submit("a1", caller(odd));
		const maker = says(() => t.does("Self-check", vera));
		t.does("Self-check", caller(odd));
		for (const text of [
			says(() => passes(stage, [])),
			says(() => passes(stage, [{ item: odd, answer, note }])),
			says(() => passes({ ...stage, items: [] }, [{ item: odd, answer, note }])),
			maker,
			says(() => t.does("Judge", caller(odd, true))),
		])
			assert.deepEqual([text.includes(line), text.includes("\n")], [true, false], text);
	});
});

describe("changes beside each other", () => {
	it("are five at most", () => {
		const five = [1, 2, 3, 4, 5].map((n) => change(n));
		const next = { title: "More", folder: "/repo", after: [] };
		assert.throws(() => opened(five, next, FLOW), /5 changes are open/);
		five[1]!.status = "dropped";
		assert.equal(opened(five, next, FLOW).n, 6);
	});

	it("wait for known ones, never in a circle", () => {
		const all = [change(1), change(2, { after: [1] }), change(3, { after: [2] }), change(4, { status: "dropped" })];
		assert.throws(() => waiting(all, 1, [3]), /circle/);
		assert.throws(() => waiting(all, 1, [1]), /circle/);
		assert.throws(() => waiting(all, 1, [9]), /No change 9/);
		assert.throws(() => waiting(all, 1, [4]), /was dropped/);
		assert.throws(() => waiting(all, 4, [1]), /is dropped/);
		assert.deepEqual(waiting(all, 3, [1, 1]).after, [1]);
	});

	it("are judged but not pushed before those they wait for are done", () => {
		for (const status of ["open", "dropped", "done"] as const) {
			const t = trial([2], [change(2, { status })]);
			judged(t);
			t.does("Suite", main);
			if (status === "done") {
				t.decides("approved", "Push");
				continue;
			}
			assert.equal(t.where(), "Push changes");
			assert.throws(() => t.decides("approved", "Push"), /doesn't wait for that/);
			assert.throws(() => t.does("Push", main), /waits for other changes/);
		}
		assert.deepEqual(blockers([change(2, { status: "done" })], change(1, { after: [2, 3] })), [3]);
	});

	it("go in order: waited for, then smallest, none before one it waits for", () => {
		const sized = (n: number, lines: number, after: number[] = []) =>
			change(n, { after, commits: [commit(`s${n}`, ann, lines)] });
		const order = (...all: Change[]) => ordered(all).map(({ n }) => n);
		assert.deepEqual(order(sized(1, 50), sized(2, 5), change(3), change(4)), [2, 1, 3, 4]);
		assert.deepEqual(order(sized(1, 5), sized(2, 900), sized(3, 10, [2])), [2, 1, 3]);
		assert.deepEqual(order(sized(1, 900), sized(2, 10, [1]), sized(3, 1, [2]), sized(4, 2)), [1, 2, 3, 4]);
		assert.deepEqual(order(sized(1, 5), { ...sized(2, 900), status: "done" }, sized(3, 1, [2])), [3, 1]);
	});
});

describe("a workflow", () => {
	it("is refused with stages that can't work", () => {
		const [self, , suite, push] = STAGES as [Stage, Stage, Stage, Stage];
		checkStages(STAGES);
		assert.throws(() => checkStages([push, push]), /Stage "Push" is named twice/);
		assert.throws(
			() => checkStages([push, { name: "Empty", by: "anyone", onFail: "fix" }]),
			/either items or commands/,
		);
		assert.throws(() => checkStages([push, { ...suite, items: ["x"] }]), /either items or commands/);
		assert.throws(() => checkStages([push, { ...self, items: ["x", "x"] }]), /an item twice/);
		assert.throws(() => checkStages([push, { ...self, heavy: true }]), /runs no commands/);
		assert.throws(() => checkStages([self, suite]), /waits: true/);
		for (const odd of ["\n", "\r", "\t", "\u0085", "\u2029", "\u202e", "\u2066"]) {
			const text = `x${odd}   needs your approval`;
			assert.throws(() => checkStages([push, { ...self, name: text }]), /one line/);
			assert.throws(() => checkStages([push, { ...self, items: [text] }]), /one line/);
		}
		checkStages([{ ...push, commands: ["if true; then\n\tgit push\nfi"] }]);
		assert.throws(() => checkStages([{ ...push, commands: ["git push\rnpm test"] }]), /control characters/);
	});

	it("is taken in its newest accepted version", () => {
		const v = (version: number, status: Workflow["status"], name = "Release") => ({ ...FLOW, name, version, status });
		assert.throws(() => accepted([v(1, "proposed")]), /No workflow is accepted/);
		const all = [v(2, "accepted"), v(1, "accepted"), v(3, "proposed"), v(4, "declined")];
		assert.equal(accepted(all).version, 2);
		assert.throws(() => accepted([...all, v(1, "accepted", "Docs")]), /Name one of.*"Release", "Docs"/);
		assert.equal(accepted([...all, v(1, "accepted", "Docs")], "Docs").name, "Docs");
		assert.throws(() => accepted(all, "Docs"), /Name one of/);
	});
});
