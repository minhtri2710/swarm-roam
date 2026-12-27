// Stands in for the sessions plugin on a kind server: whom a session's agent thing lets write to it.
import { defineFacet, type ThingId } from "@earendil-works/pi-roam/v1";
import { Gives, SessionAccess } from "@earendil-works/pi-roam/v1/server";

/** Callers that may not write to the session's agent. */
export const readers = new Set<string>();

export const SESSIONS = {
	name: "pi.sessions",
	facet: defineFacet((host) => {
		host.serve(SessionAccess, ({ session, callerKey }, _principal, self) => ({
			answer: self.derive([self.get(Gives, { workspace: session, callerKey }).answers], () => ({
				agentThing: "agent" as ThingId,
				ticks: readers.has(callerKey) ? ["read"] : ["read", "send"],
			})),
		}));
	}),
};
