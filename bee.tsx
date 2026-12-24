// The bees, ported from pi-swarm's sprites: pixels as inline SVG, coloured by what a member is doing now.
import type { RunState } from "@earendil-works/pi-roam/v1/sessions";
import styles from "./board.module.css";
import type { SwarmState } from "./contract.ts";

/** `new`: approved, but not started. */
export type BeeState = "working" | "idle" | "approval" | "failed" | "stopped" | "new";

const RUNS = { busy: "working", idle: "idle", failed: "failed", stopped: "stopped" } as const;

/** What a member does now; `run` is its conversation's, undefined before it has one. */
export function beeOf(
	{ approved, finished }: Pick<SwarmState, "approved" | "finished">,
	run: RunState["kind"] | undefined,
): BeeState {
	if (run !== undefined) return RUNS[run];
	return approved || finished !== undefined ? "new" : "approval";
}

/** The coordinator always has a conversation; while the plan waits for a person, so does it. */
export const coordinatorBee = (
	swarm: Pick<SwarmState, "approved" | "finished">,
	run: RunState["kind"] = "idle",
): BeeState => (run === "idle" && beeOf(swarm, undefined) === "approval" ? "approval" : RUNS[run]);

/*
 * The keys of the pixels: O outline, a antennae; H L Y S the body from the lit top left to the shaded belly; k s K a
 * stripe from light to shade; V W w a wing's glint, pane and edge; P the blush; C c G J the crown and its jewel; * E the
 * eye; Z ! what rises above the bee.
 */
const FLYING = [
	"..........ww......!!",
	".........w*Vw.....!!",
	".....a...wVVWwww..!!",
	".aa...a..wVWWwVWWw!!",
	"...a..a..wVWwwVWw...",
	"....a.a...wWwwWw..!!",
	"....a.SSSKwwKww...!!",
	"....SSLLkkLLkkOO....",
];
const FOLDED = [
	"........ZZZ.........",
	"..........Z.........",
	".....a...Z..........",
	".aa...a.ZZZ.........",
	"...a..a.............",
	"....a.a.....wwwww...",
	"....a.SSSKOwVVWWWw..",
	"....SSLLkkLLwwwwww..",
];
const BODY = [
	"...SLLHHLkkLLkkYO...",
	"..OLLLHLLssYYssYO...",
	"..OY*EYYYssYYssSSO..",
	"..OYEEYYYssYYssSSO..",
	"..OYYYYYYssYYssSSOOO",
	"..OPPYYYYKKYYKKSSO..",
	"...OSSSSSKKSSKKSO...",
	"....OOSSKKSSKKOO....",
	"......OOOOOOOO......",
];
/** The coordinator's, in place of antennae, from row 3 and column 3. */
const CROWN = ["..C..", "C.C.C", "cGJGc", "cGGGc"];

type Palette = Record<string, string>;
const palette = (colors: string): Palette => {
	const [a, O, H, L, Y, S, k, s, K] = colors.split(" ") as [string, ...string[]];
	return {
		...({ a, O, H, L, Y, S, k, s, K } as Palette),
		...{ "*": "#fff", E: "#1c1018", P: "#f58f94", w: "#7f95bd", V: "#e9f2fc", W: "#b9cbe4" },
		...{ C: "#fff0b0", c: "#b0701e", G: "#f4c542", J: "#e2355f" },
	};
};
const DOZING = {
	...palette("#4d3d39 #33231f #eadabf #c9a67c #a57f5a #74503a #54443a #33251f #1c1416"),
	Z: "#9a9bb8",
};
const PALETTES: Record<BeeState, Palette> = {
	working: palette("#5d3a34 #43201a #fff6d0 #fbdf7c #eebb42 #b8622c #5c4a3c #38261f #1f1216"),
	idle: DOZING,
	new: DOZING,
	approval: {
		...palette("#61352c #471b12 #ffe9cc #ffb566 #f28830 #b8441c #664034 #40211a #22100f"),
		"!": "#f28830",
	},
	failed: palette("#5d2a3c #431022 #fbdcd2 #f08c82 #dc4c58 #9c2f58 #5e3543 #3b1a29 #1f0d18"),
	stopped: {
		...palette("#44444a #2a2a30 #d8d8de #aeaeb7 #888892 #5b5b64 #4a4a52 #2b2b31 #17171b"),
		...{ w: "#66666f", V: "#a2a2aa", W: "#85858e", P: "#888892" },
	},
};

function pixels(state: BeeState, crowned: boolean): string[] {
	const asleep = state === "idle" || state === "new" || state === "stopped";
	const rows = [...(asleep ? FOLDED : FLYING), ...BODY];
	if (crowned) {
		for (let y = 0; y < 7; y += 1) rows[y] = rows[y]!.replaceAll("a", ".");
		for (const [y, band] of CROWN.entries()) rows[y + 3] = `...${band}${rows[y + 3]!.slice(8)}`;
	}
	if (asleep) {
		rows[10] = "..OYYYYYYssYYssSSO..";
		rows[11] = "..OYEEEYYssYYssSSO..";
	}
	return rows;
}

/** One bee, hidden from screen readers: the state stands in words beside it. */
export function Bee({
	state,
	crowned,
	large,
}: {
	readonly state: BeeState;
	readonly crowned: boolean;
	readonly large?: boolean;
}) {
	const paths = new Map<string, string>();
	for (const [y, row] of pixels(state, crowned).entries())
		for (const [x, key] of [...row].entries()) {
			const color = PALETTES[state][key];
			if (color !== undefined) paths.set(color, `${paths.get(color) ?? ""}M${x} ${y}h1v1h-1z`);
		}
	return (
		<svg
			aria-hidden="true"
			className={`${styles.bee} ${large ? styles.large : ""} ${state === "working" ? styles.working : ""}`}
			data-bee={state}
			shapeRendering="crispEdges"
			viewBox="0 0 20 17"
		>
			{[...paths].map(([color, d]) => (
				<path d={d} fill={color} key={color} />
			))}
		</svg>
	);
}
