// The cards of what else waits for a person in a swarm: a change to approve or decide on, a proposed workflow. They are
// raised and closed from the swarm as it is, not by the call that made it wait, so a worker that was away catches up.
import { randomInt } from "node:crypto";
import {
	type Context,
	isChordError,
	ManagedThingsList,
	type NativeWatchable,
	type RequestId,
	reportError,
	type Self,
	SessionRequests,
	SessionRequestWrites,
	type Static,
	sleep,
	until,
	untilAborted,
	Workspace,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { defineDoc, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { type FlowView, type SwarmId, SwarmKind, type SwarmState, WaitCard } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";

type Waits = Static<typeof WaitCard.input>["waits"];
type Wait = {
	swarm: SwarmId;
	waits: Waits;
	conversation: string;
	/** Raised again under the same one, it is the same request. */
	invocation: string;
	/** Missing until it is known to be raised. */
	request?: RequestId;
};

/** The waits asked about, by `keyOf`, until they are over. Each is noted before its card is raised, so none is forgotten. */
export const WaitsDoc = defineDoc<{ waits: Record<string, Wait> }>({
	kind: swarmPlugin.id("waits"),
	version: 1,
	scope: "session",
	initial: () => ({ waits: {} }),
	checkpointWhen: () => true,
});

/** The first wait before a card that could not be raised or closed is tried again; each next one is twice as long. */
const AGAIN_MS = 1_000;
/** Whether `error` may pass by waiting. */
const passing = (error: unknown) =>
	isChordError(error) && !isChordError(error, "invalid") && !isChordError(error, "forbidden");

type Followed = {
	readonly thing: SwarmId;
	/** 0: it lives in this session. In one above, nobody decides from here. */
	readonly depth: number;
	readonly swarm: NativeWatchable<SwarmState>;
	readonly flow: NativeWatchable<FlowView>;
};

/** Far from those the session's calls count from 1: no call waits for a card's end. */
const newInvocation = () => String(randomInt(2 ** 40, 2 ** 48 - 1));

/** What waits for a person in a swarm, by a key of what is decided: the stage of a commit, or a version of a workflow. */
export function waitsOf(
	{ approved, finished }: Pick<SwarmState, "approved" | "finished">,
	{ changes, workflows }: FlowView,
): Map<string, Waits> {
	const found = new Map<string, Waits>();
	if (finished !== undefined) return found;
	for (const { name, version, status } of workflows)
		if (status === "proposed") found.set(`workflow ${version} ${name}`, "workflow");
	// Until the plan is approved that is what waits, and its approval takes back those given before.
	if (!approved) return found;
	for (const { n, needs, commits, at } of changes)
		if (needs === "approval" || needs === "decision") found.set([needs, n, commits.at(-1)?.sha, at].join(" "), needs);
	return found;
}

export class WaitCards {
	readonly #harness;
	readonly #settings;
	readonly #runtime;
	#live: Context | undefined;
	#swarms: readonly Followed[] = [];
	#stop = () => {};
	#stopLook = () => {};
	/** Whether the next look also asks how the cards ended: once for a start and for each run, so none comes back at once. */
	#ask = true;
	/** The cards whose own question failed: only those are asked about again without a new run. */
	readonly #unasked = new Set<string>();
	/** One at a time: two could raise the same card. */
	#queue: Promise<unknown> = Promise.resolve();

	constructor(self: Self) {
		this.#harness = self.registry(SessionHarness);
		this.#settings = self.registry(SessionSettings);
		this.#runtime = self.registry(WorkerRuntime);
		self.onLive(async (live) => {
			this.#live = live;
			this.follow(this.#swarms);
			await untilAborted(live);
			this.#live = undefined;
		});
	}

	/** Follows the session's swarms in place of those before. */
	follow(swarms: readonly Followed[]): void {
		this.#swarms = swarms;
		this.#stop();
		if (this.#live === undefined) return;
		const { context, cancel } = withCancel(this.#live);
		this.#stop = () => cancel();
		this.#look();
		for (const { swarm, flow } of swarms)
			for (const value of [swarm, flow])
				this.#run(context, async () => {
					const watch = await value.watch(context);
					watch.start(async (call) => {
						if (call.kind === "value") this.#look();
					});
					// Changed before the watch began.
					this.#look();
				});
	}

	/** A run of the session ended: a card that no person closed, as an agent or the session's archive did, comes again. */
	askAgain(): void {
		this.#ask = true;
		this.#look();
	}

	/** Looks at all now, and again later while something could not be done: ever more seldom, so the worker may sleep. */
	#look(): void {
		this.#stopLook();
		const live = this.#live;
		if (live === undefined) return;
		const { context, cancel } = withCancel(live);
		this.#stopLook = () => cancel();
		this.#run(context, async () => {
			for (let wait = AGAIN_MS; ; wait *= 2) {
				// To its end, also when a later look comes: so no two overlap.
				const mine = this.#queue.then(() => this.#tidy(live));
				this.#queue = mine.catch(() => {});
				const all = await mine.catch((error) => {
					live.abortSignal?.throwIfAborted();
					reportError("swarm: the cards of what waits", error, context);
					return !passing(error);
				});
				if (all) return;
				await sleep(wait, context);
			}
		});
	}

	/** Raises the cards that are missing and closes those of waits that are over; false: look again soon. */
	async #tidy(context: Context): Promise<boolean> {
		context.abortSignal?.throwIfAborted();
		const { durable } = (await until(this.#harness, (open) => open !== undefined, context))!;
		const settings = await until(this.#settings, (now) => now?.known === true || now?.ended === true, context);
		if (settings?.known !== true) return true;
		const waiting = new Map<string, Pick<Wait, "swarm" | "waits">>();
		for (const { thing, depth, swarm, flow } of this.#swarms)
			if (depth === 0)
				for (const [key, waits] of waitsOf(swarm.value, flow.value))
					waiting.set(`${thing} ${key}`, { swarm: thing, waits });
		const noted = (await durable.snapshot(WaitsDoc, context))?.waits ?? {};
		const missing = [...waiting].filter(([key]) => noted[key] === undefined);
		if (missing.length > 0)
			await durable.commit(async (tx) => {
				const { waits } = await tx.doc(WaitsDoc);
				// The plugin's code from before a reload may have noted it meanwhile.
				for (const [key, wait] of missing)
					waits[key] ??= { ...wait, conversation: settings.main, invocation: newInvocation() };
			}, context);
		const { host, session } = this.#runtime.value;
		let all = true;
		const allNoted = Object.entries((await durable.snapshot(WaitsDoc, context))?.waits ?? {});
		const run = this.#ask;
		this.#ask = false;
		for (const [key, noted] of allNoted) {
			let wait = noted;
			const ask = this.#unasked.delete(key) || run;
			let asking = false;
			const over = !waiting.has(key);
			if (!over && wait.request !== undefined && !ask) continue;
			try {
				if (!over && wait.request !== undefined) {
					const { request, ...rest } = wait;
					asking = true;
					const { status } = await host.root(
						async (ctx) => (await ctx.get(SessionRequests, { session })).read({ request }, ctx),
						context,
					);
					// What a person answered or declined stays so.
					if (status !== "closed" && status !== "expired") continue;
					wait = { ...rest, invocation: newInvocation() };
					const mine = await durable.commit(async (tx) => {
						const { waits } = await tx.doc(WaitsDoc);
						if (waits[key]?.request !== request) return false;
						waits[key] = wait;
						return true;
					}, context);
					if (!mine) continue;
					asking = false;
				}
				if (over && !(await this.#known(wait.swarm, context))) {
					all = false;
					continue;
				}
				const request = await host.root(async (ctx) => {
					const writes = await ctx.get(SessionRequestWrites, { session });
					const { swarm, waits, conversation, invocation } = wait;
					const origin = { conversation, toolCall: "swarm" };
					const raise = { type: WaitCard.name, input: { swarm, waits }, why: "", origin, invocation };
					const id = wait.request ?? (await writes.raise(raise, ctx)).request;
					if (over) await writes.withdraw({ request: id }, ctx);
					return id;
				}, context);
				const mine = await durable.commit(async (tx) => {
					const { waits } = await tx.doc(WaitsDoc);
					if (waits[key]?.invocation !== wait.invocation) return false;
					if (over) delete waits[key];
					else waits[key] = { ...wait, request };
					return true;
				}, context);
				// Another card was noted meanwhile, by the plugin's code from before a reload: that one stays.
				if (!mine)
					await host.root(async (ctx) => {
						await (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx);
					}, context);
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				reportError("swarm: a card of what waits", error, context);
				// The others go on.
				if (!passing(error)) continue;
				all = false;
				if (asking) this.#unasked.add(key);
			}
		}
		return all;
	}

	/** Whether what `swarm` waits for is known: it is followed, or removed. One that only can't be read keeps its cards. */
	async #known(swarm: SwarmId, context: Context): Promise<boolean> {
		if (this.#swarms.some(({ thing }) => thing === swarm)) return true;
		const { host, session: workspace } = this.#runtime.value;
		return host.root(async (ctx) => {
			// Who may move things here is shown also those they can't read.
			if (withTicks(await ctx.get(Workspace, { workspace }), "move") === undefined) return false;
			const { list } = await ctx.get(ManagedThingsList, { workspace, kind: SwarmKind.name, from: "here" });
			return (await until(list, () => true, ctx)).rows.every(({ thing }) => thing !== swarm);
		}, context);
	}

	#run(context: Context, act: () => Promise<void>): void {
		act().catch((error) => {
			if (context.abortSignal?.aborted !== true) reportError("swarm: following what waits", error, context);
		});
	}
}
