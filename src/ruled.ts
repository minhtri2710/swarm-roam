import { invalid, isChordError } from "@earendil-works/pi-roam/v1";

/** What the swarm's rules refuse, as the refusal of a call. */
export function ruled<T>(rule: () => T): T {
	try {
		return rule();
	} catch (error) {
		throw isChordError(error) ? error : invalid("args", (error as Error).message);
	}
}
