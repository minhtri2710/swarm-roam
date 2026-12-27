// Pi Roam's register for component tests, on a machine where Pi Roam is linked into node_modules: its bundler looks for
// @testing-library/dom beside its own real folder, so it gets this package's as a last place to look. It also knows only
// where older versions of Playwright put a Mac's Chromium.
import { existsSync, globSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

registerHooks({
	resolve: (name, context, next) => {
		const found = next(name, context);
		if (name !== "esbuild" || !/\/in-page\/bundle\.[jt]s$/.test(context.parentURL ?? "")) return found;
		return { url: `esbuild-here:${found.url}`, format: "module", shortCircuit: true };
	},
	load: (url, context, next) => {
		if (!url.startsWith("esbuild-here:")) return next(url, context);
		const source = `import esbuild from ${JSON.stringify(url.slice("esbuild-here:".length))};
export const build = (options) =>
	esbuild.build({ ...options, nodePaths: [${JSON.stringify(join(import.meta.dirname, "../node_modules"))}] });`;
		return { format: "module", source, shortCircuit: true };
	},
});

const APP = "Google Chrome for Testing";
const installed = ["Google Chrome", "Chromium"].some((name) => existsSync(`/Applications/${name}.app`));
if (process.platform === "darwin" && !process.env.CHROMIUM_BIN && !installed) {
	const kept = join(homedir(), "Library/Caches/ms-playwright");
	const revision = (path) => Number(/^chromium-(\d+)/.exec(path)?.[1]);
	const [newest] = globSync(`chromium-*/chrome-mac*/${APP}.app/Contents/MacOS/${APP}`, { cwd: kept }).sort(
		(a, b) => revision(b) - revision(a),
	);
	if (newest !== undefined) process.env.CHROMIUM_BIN = join(kept, newest);
}
// Set for the test files' processes too, which run this again.
if (process.platform !== "win32" && process.env.CHROMIUM_BIN && !process.env.TEST_CHROMIUM) {
	process.env.TEST_CHROMIUM = process.env.CHROMIUM_BIN;
	process.env.CHROMIUM_BIN = join(import.meta.dirname, "chromium.sh");
}
await import("@earendil-works/pi-roam/v1/testing/register");
