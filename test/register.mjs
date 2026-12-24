// Pi Roam is linked here, so each side looks for the other's packages in the wrong folder: its page test kit finds this
// package's test libraries, and this plugin's files find Pi Roam's React and Elanor, the ones its page runs on.
import { registerHooks } from "node:module";

const piRoam = import.meta.resolve("@earendil-works/pi-roam/v1");
registerHooks({
	resolve(name, context, next) {
		if (/^(@testing-library\/|jsdom$)/.test(name)) return next(name, { ...context, parentURL: import.meta.url });
		if (/^(react(-dom)?|@earendil-works\/elanor-react)(\/|$)/.test(name))
			return next(name, { ...context, parentURL: piRoam });
		return next(name, context);
	},
});
await import("@earendil-works/pi-roam/v1/testing/page");
