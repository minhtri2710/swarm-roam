// What the plan card's cases do on their server: the card a session's agent raises, and what its coordinator was told.
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	Request,
	type RequestId,
	type SessionId,
	SessionRequests,
	sessionOf,
	sleep,
	type ThingId,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { RequestOutcomeOf } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { agentAsks, caseServer, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { PlanCard, type SwarmId, WaitCard } from "../contract.ts";

/** The card of the plan with `revision`, raised as the plan tool raises it, and where Pi put it. */
export async function raised(workspace: WorkspaceId, swarm: SwarmId, revision: number) {
	const input = { swarm, revision };
	const request = await agentAsks(caseServer().host, sessionOf(workspace)!, PlanCard, { input, why: "" }, context);
	return placed(request);
}

/** Where Pi put the card of `request`. */
async function placed(request: RequestId) {
	const server = caseServer();
	// Pi draws the card only at its entry in the conversation, which comes a moment after the raise.
	return (await server.client(await owner(server, context), context)).root(async (ctx) => {
		const held = await ctx.get(Request, { request });
		for (;;) {
			const { conversation } = await withTicks(held, "view")!.read({}, ctx);
			if (conversation?.entry !== undefined)
				return { request, conversation: conversation.key, entry: conversation.entry };
			await sleep(20, within("the card's entry", ctx));
		}
	}, context);
}

/** The card that the session's own worker raises for what waits in its swarm, and where Pi put it. */
export async function waitRaised(workspace: WorkspaceId) {
	// Reading its conversation starts the worker.
	await approvalsTold(workspace);
	const session = sessionOf(workspace)!;
	const request = await caseServer().host.root(
		async (ctx) => {
			const requests = await ctx.get(SessionRequests, { session });
			const limit = within("the card", ctx);
			for (;;) {
				const { rows } = await requests.page({ closed: false, limit: 10 }, ctx);
				const card = rows.find(({ type }) => type === WaitCard.name);
				if (card !== undefined) return card.request;
				await sleep(20, limit);
			}
		},
		context,
		{ principal: { kind: "worker", session } },
	);
	return placed(request);
}

const mainOf = (workspace: WorkspaceId) =>
	caseServer().host.root(async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
		const [row] = (await until(list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace, thing: idOf(AgentKind, row!)! });
		return (await until(withTicks(agent, "read")!.main, (key) => key !== null, within("main", ctx)))!;
	}, context);

/** How the card ended: `open`, or its kind and answer. */
export async function endOf(request: RequestId): Promise<string> {
	return caseServer().host.root(async (ctx) => {
		const { outcome } = await ctx.get(RequestOutcomeOf, { request });
		const now = await until(outcome, () => true, ctx);
		return now.kind === "resolved" ? (now.result as { text: string }).text : now.kind;
	}, context);
}

/** How often the coordinator was told of an approval. */
export async function approvalsTold(workspace: WorkspaceId): Promise<number> {
	const conversation = await mainOf(workspace);
	return caseServer().host.root(async (ctx) => {
		const feed = await ctx.get(AgentConversation, { session: sessionOf(workspace)!, conversation });
		const { items } = await withTicks(feed, "read")!.entries({ limit: 100, order: "descending" }, ctx);
		return JSON.stringify(items).split("Approved: 3 members can start.").length - 1;
	}, context);
}

/** The session's agent thing. */
export async function agentOf(workspace: WorkspaceId): Promise<ThingId> {
	return caseServer().host.root(async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
		return (await until(list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows[0]!.thing;
	}, context);
}

/** Makes `session` Private: who is only in the workspace around it loses it. */
export async function makePrivate(session: SessionId): Promise<void> {
	const server = caseServer();
	const person = await server.client(await owner(server, context), context);
	await person.root(async (ctx) => {
		const place = await ctx.get(Workspace, { workspace: session as unknown as WorkspaceId });
		await withTicks(place, "share")!.setPrivate({ private: true }, ctx);
	}, context);
}
