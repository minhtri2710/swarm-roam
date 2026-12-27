// The approvals no coordinator is known to have heard of yet. One is put here before it is saved and dropped once it was
// told, so a server that stops in between tells it when it starts again. Server code only: it checks no caller.
import {
	type FacetHost,
	int,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { swarmPlugin } from "../plugin.ts";

const Approval = obj({ swarm: str(), workspace: WorkspaceId, revision: int() });
export type Approval = Static<typeof Approval>;

const Stored = swarmPlugin.document("untold", {
	version: 1,
	schema: obj({ approvals: map(Approval) }),
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ approvals: {} }),
});

export const Untold = swarmPlugin.local("untold-store", {
	version: 1,
	params: {},
	members: {
		/** By the id each is told with. */
		approvals: map(Approval),
		put: method(obj({ id: str(), approval: Approval })),
		drop: method(obj({ id: str() })),
	},
});

export function serveUntold(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Untold, (_params, self) => {
		const stored = self.document(Stored);
		return {
			approvals: self.derive([stored], ([{ approvals }]) => approvals),
			put: async ({ id, approval }, ctx) => {
				await stored.change((draft) => {
					// One left of an approval that was never saved must not pass for this one.
					for (const [other, { swarm }] of Object.entries(draft.approvals))
						if (swarm === approval.swarm) delete draft.approvals[other];
					draft.approvals[id] = approval;
				}, ctx);
				return null;
			},
			drop: async ({ id }, ctx) => {
				await stored.change((draft) => {
					delete draft.approvals[id];
				}, ctx);
				return null;
			},
		};
	});
}
