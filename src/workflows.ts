// The workflows of this Pi, every version of each, and the notices no coordinator is known to have heard yet: as an
// approval (`untold.ts`), one is put here before the decision it tells is saved, and dropped once it was told. Server code
// only: it checks no caller.
import {
	arr,
	bool,
	type FacetHost,
	int,
	map,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { PROPOSAL, Workflow } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";
import { ruled } from "./ruled.ts";

const Stored = swarmPlugin.document("workflows", {
	version: 1,
	schema: obj({ workflows: arr(Workflow) }),
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ workflows: [] }),
});

/** `workflow`: the version decided on; the swarm's own notices have the text of any other decision. */
const NOTICE = {
	swarm: str(),
	workspace: WorkspaceId,
	workflow: opt(obj({ name: str(), version: int() })),
};
export type Told = {
	swarm: string;
	workspace: WorkspaceId;
	workflow?: { name: string; version: number } | undefined;
};
const Told = obj(NOTICE);
const Waiting = map(Told);
const Telling = swarmPlugin.document("telling", {
	version: 1,
	schema: obj({ notices: Waiting }),
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ notices: {} }),
});

export const Workflows = swarmPlugin.local("workflows-store", {
	version: 1,
	params: {},
	members: {
		workflows: arr(Workflow),
		propose: method(obj({ ...PROPOSAL, swarm: str(), by: str() }), int()),
		/** `swarm`: whose board was asked. */
		decide: method(obj({ name: str(), version: int(), swarm: str(), accept: bool(), by: str() })),
		telling: Waiting,
		tell: method(obj({ id: str(), ...NOTICE })),
		told: method(obj({ id: str() })),
	},
});

export function serveWorkflows(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Workflows, (_params, self) => {
		const stored = self.document(Stored);
		const telling = self.document(Telling);
		return {
			workflows: self.derive([stored], ([{ workflows }]) => workflows),
			propose: ({ by, ...proposal }, ctx) =>
				stored.change(({ workflows }) => {
					const same = workflows.filter(({ name }) => name === proposal.name);
					for (const one of same) if (one.status === "proposed") one.status = "replaced";
					const version = Math.max(0, ...same.map((one) => one.version)) + 1;
					workflows.push({ ...proposal, version, status: "proposed", proposedBy: by, proposedAt: Date.now() });
					return version;
				}, ctx),
			decide: async ({ name, version, swarm, accept, by }, ctx) => {
				await stored.change(({ workflows }) => {
					const same = workflows.filter((one) => one.name === name);
					const one = same.find((other) => other.version === version && other.swarm === swarm);
					if (one?.status !== "proposed")
						return ruled(() => {
							throw new Error("This proposal was replaced or decided since");
						});
					if (accept) for (const other of same) if (other.status === "accepted") other.status = "replaced";
					one.status = accept ? "accepted" : "declined";
					one.decidedBy = by;
					one.decidedAt = Date.now();
				}, ctx);
				return null;
			},
			telling: self.derive([telling], ([{ notices }]) => notices),
			tell: async ({ id, ...of }, ctx) => {
				await telling.change((draft) => {
					draft.notices[id] = of;
				}, ctx);
				return null;
			},
			told: async ({ id }, ctx) => {
				await telling.change((draft) => {
					delete draft.notices[id];
				}, ctx);
				return null;
			},
		};
	});
}
