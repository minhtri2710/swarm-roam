// The cards of plans that wait: raised by the plan tool, closed here once their plan needs no answer. A card left open
// harms nothing (`card.tsx` compares it with the live swarm).
import {
	type Context,
	type NativeWatchable,
	type RequestId,
	reportError,
	type Self,
	SessionRequestWrites,
	sleep,
	until,
	untilAborted,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import {
	defineDoc,
	raiseAsAgents,
	type ToolExecutionApi,
	WorkerRuntime,
	withRequestInvocation,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { PlanCard, type SwarmId, type SwarmState } from "../contract.ts";
import { swarmPlugin } from "../plugin.ts";

/** The cards not known to be closed, by swarm, the newest last. */
export const CardsDoc = defineDoc<{ cards: Record<string, RequestId[]> }>({
	kind: swarmPlugin.id("cards"),
	version: 1,
	scope: "session",
	initial: () => ({ cards: {} }),
	checkpointWhen: () => true,
});

/** How long the page that approved has to close its card itself, which then says so. */
const ANSWER_MS = 5_000;

type Followed = { readonly thing: SwarmId; readonly swarm: NativeWatchable<SwarmState> };
const settled = ({ approved, finished }: SwarmState) => approved || finished !== undefined;

export class PlanCards {
	readonly #harness;
	readonly #writes;
	#live: Context | undefined;
	#swarms: readonly Followed[] = [];
	#stop = () => {};

	constructor(self: Self) {
		this.#harness = self.registry(SessionHarness);
		this.#writes = self.get(SessionRequestWrites, { session: self.registry(WorkerRuntime).value.session });
		self.onLive(async (live) => {
			this.#live = live;
			this.follow(this.#swarms);
			await untilAborted(live);
			this.#live = undefined;
		});
	}

	/** Raises the card of `swarm`'s plan, and closes those of its earlier plans. Without a card the plan waits all the same. */
	async raise(
		swarm: SwarmId,
		{ revision, goal, members }: SwarmState,
		api: ToolExecutionApi,
		context: Context,
	): Promise<void> {
		try {
			const input = { swarm, revision, goal, members: members.map(({ name }) => name) };
			const { request } = await raiseAsAgents(PlanCard, { input, why: "" }, withRequestInvocation(api, context));
			await this.#durable.commit(async (tx) => {
				const { cards } = await tx.doc(CardsDoc);
				cards[swarm] = [...(cards[swarm] ?? []).filter((one) => one !== request), request];
			}, context);
			await this.#close(swarm, 1, context);
		} catch (error) {
			context.abortSignal?.throwIfAborted();
			reportError("swarm: a plan's card", error, context);
			return;
		}
		// Decided on the board while the card was raised.
		const now = this.#swarms.find(({ thing }) => thing === swarm)?.swarm;
		if (now !== undefined && this.#live !== undefined) this.#check(swarm, now, this.#live);
	}

	/** Follows the session's swarms in place of those before. */
	follow(swarms: readonly Followed[]): void {
		this.#swarms = swarms;
		this.#stop();
		if (this.#live === undefined) return;
		const { context, cancel } = withCancel(this.#live);
		this.#stop = () => cancel();
		for (const { thing, swarm } of swarms) {
			this.#check(thing, swarm, context);
			let was = settled(swarm.value);
			this.#run(context, async () => {
				const watch = await swarm.watch(context);
				watch.start(async (call) => {
					if (call.kind !== "value") return;
					const is = settled(call.value);
					if (is && !was) this.#check(thing, swarm, context);
					was = is;
				});
			});
		}
	}

	/** Closes the cards of `swarm` if it is approved or finished. */
	#check(thing: SwarmId, swarm: NativeWatchable<SwarmState>, context: Context): void {
		if (!settled(swarm.value)) return;
		this.#run(context, async () => {
			await until(this.#harness, (open) => open !== undefined, context);
			if (swarm.value.finished === undefined) await sleep(ANSWER_MS, context);
			if (settled(swarm.value)) await this.#close(thing, 0, context);
		});
	}

	/** Closes all cards of `swarm` but the `keep` newest. One a person answered stays answered. */
	async #close(swarm: SwarmId, keep: number, context: Context): Promise<void> {
		const open = (await this.#durable.snapshot(CardsDoc, context))?.cards[swarm] ?? [];
		const over = open.slice(0, open.length - keep);
		if (over.length === 0) return;
		for (const request of over) await this.#writes.withdraw({ request }, context);
		await this.#durable.commit(async (tx) => {
			const { cards } = await tx.doc(CardsDoc);
			const left = (cards[swarm] ?? []).filter((one) => !over.includes(one));
			if (left.length > 0) cards[swarm] = left;
			else delete cards[swarm];
		}, context);
	}

	#run(context: Context, act: () => Promise<void>): void {
		act().catch((error) => {
			// They stay in the document for the worker's next start.
			if (context.abortSignal?.aborted !== true) reportError("swarm: closing a plan's card", error, context);
		});
	}

	get #durable() {
		const open = this.#harness.value;
		if (open === undefined) throw new Error("The session is not open yet: try again.");
		return open.durable;
	}
}
