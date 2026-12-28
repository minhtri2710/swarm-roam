// The line of stages whose commands wait or run: one at a time per change, and one heavy one per Pi. It is the list of
// who holds a `Run` (Chord's presence), as the Lane plugin does it, so nothing stored can stay behind.
import {
	type Admission,
	allow,
	arr,
	bool,
	constant,
	deny,
	type FacetHost,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { Run, RunRow } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";

export const Runs = swarmPlugin.local("runs", {
	version: 1,
	params: {},
	members: {
		rows: arr(RunRow),
		start: method(obj({ key: str() }), bool()),
		reads: method(obj({ key: str(), on: bool() })),
	},
});

/** Those that started, and those that read packages, by `keyOf`. In memory, which a reload of the plugin leaves as it is. */
const Started = swarmPlugin.document("started-runs", {
	version: 1,
	schema: obj({ started: map(bool()), reading: map(bool()) }),
	initial: () => ({ started: {}, reading: {} }),
});

type Held = Omit<RunRow, "ahead" | "started" | "reading">;
type Marks = Readonly<Record<string, boolean>>;
/** A worker chooses its run's id, so only its session's id makes it one run. */
const keyOf = ({ session, run }: Pick<Held, "session" | "run">) => `${session}/${run}`;

/** Those that run, then the others as they came, each with how many of those before it keep it from starting. */
export function lineOf(held: readonly Held[], started: Marks, reading: Marks = {}): RunRow[] {
	const all = held.map((one) => ({
		...one,
		started: started[keyOf(one)] === true,
		...(reading[keyOf(one)] ? { reading: true } : {}),
	}));
	const line = [...all.filter((one) => one.started), ...all.filter((one) => !one.started)];
	const sameChange = (a: Held, b: Held) => a.swarm === b.swarm && a.change === b.change;
	return line.map((one, at) => ({
		...one,
		ahead: line.slice(0, at).filter((other) => (one.heavy && other.heavy) || sameChange(one, other)).length,
	}));
}

const ADMITTED: Admission<Record<string, never>> = allow({});

export function serveRuns(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Runs, (_params, self) => {
		const marks = self.document(Started);
		const references = host.references(Run);
		return {
			rows: self.derive([references, marks], ([held, { started, reading }]) =>
				lineOf(
					held.map(({ params }) => params),
					started,
					reading,
				),
			),
			reads: async ({ key, on }, ctx) => {
				await marks.change((draft) => {
					if (on) draft.reading[key] = true;
					else delete draft.reading[key];
				}, ctx);
				return null;
			},
			start: ({ key }, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(marks);
					const held = references.value.map(({ params }) => params);
					const row = lineOf(held, draft.started).find((one) => keyOf(one) === key);
					if (row === undefined || row.ahead > 0) return false;
					const there = new Set(held.map(keyOf));
					for (const all of [draft.started, draft.reading])
						for (const one of Object.keys(all)) if (!there.has(one)) delete all[one];
					draft.started[key] = true;
					return true;
				}, ctx),
		};
	});
	host.serve(
		Run,
		(params, _principal, _admitted, self) => {
			const runs = self.get(Runs, {});
			const key = keyOf(params);
			return {
				turn: self.derive([runs.rows], ([rows]) => {
					const row = rows.find((one) => keyOf(one) === key);
					// Not listed yet: not its turn.
					return { ahead: row?.ahead ?? 1, started: row?.started ?? false };
				}),
				start: (_args, ctx) => runs.start({ key }, ctx),
				reads: ({ on }, ctx) => runs.reads({ key, on }, ctx),
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? ADMITTED
						: deny("swarm: a session's own worker only"),
				),
		},
	);
}
