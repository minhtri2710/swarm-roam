// The stops not known to be carried out yet: one is put here before it is saved and dropped once the coordinator was told
// and the members were stopped, so a server that stops in between does it when it starts again. Not among the approvals
// left untold (`untold.ts`): a version that knows no stop would tell one as an approval. Server code only.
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

/** `revision`: the swarm's once the stop is saved. */
const Stop = obj({ swarm: str(), workspace: WorkspaceId, revision: int() });
export type Stop = Static<typeof Stop>;

const Stored = swarmPlugin.document("unstopped", {
	version: 1,
	schema: obj({ stops: map(Stop) }),
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ stops: {} }),
});

export const Unstopped = swarmPlugin.local("unstopped-store", {
	version: 1,
	params: {},
	members: {
		stops: map(Stop),
		put: method(obj({ id: str(), stop: Stop })),
		drop: method(obj({ id: str() })),
	},
});

export function serveUnstopped(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Unstopped, (_params, self) => {
		const stored = self.document(Stored);
		return {
			stops: self.derive([stored], ([{ stops }]) => stops),
			put: async ({ id, stop }, ctx) => {
				await stored.change((draft) => {
					draft.stops[id] = stop;
				}, ctx);
				return null;
			},
			drop: async ({ id }, ctx) => {
				await stored.change((draft) => {
					delete draft.stops[id];
				}, ctx);
				return null;
			},
		};
	});
}
