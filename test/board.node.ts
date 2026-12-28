// What the board's cases do on their server, as the session's agents or as server code.
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	sessionOf,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, caseServer, ids, owner, testModelProvider, within } from "@earendil-works/pi-roam/v1/testing";
import { type SwarmId, SwarmKind } from "../contract.ts";

/** The agent starts subagent `name`; that one is given the same script, may start none, and works on. */
const starts = (name: string) =>
	callAnswer("codemode", {
		code: `if ("pi__subagents__tools__spawn" in tools)
	await tools.pi__subagents__tools__spawn({ name: "${name}", task: "Work", tools: ["codemode", "bash"] });
else await tools.bash({ command: "sleep 100" });`,
	});

/**
 * A session in `team` whose agent answered a first message, as one that planned a swarm has; with `working` that
 * subagent works until it is stopped.
 */
export async function talkedIn(team: WorkspaceId, working?: string): Promise<WorkspaceId> {
	const server = caseServer();
	const by = await owner(server, context);
	const script = [...(working === undefined ? [] : [starts(working)]), "Done."];
	const provider = await testModelProvider(server, { workspace: team, by, script }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	return server.host.root(async (ctx) => {
		const args = {
			workspace: team,
			name: "Session",
			input: { model },
			by: { kind: "person", person: by.person },
		} as const;
		const { workspace } = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, args, ctx);
		const { list } = await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
		const [row] = (await until(list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace, thing: idOf(AgentKind, row!)! });
		const { conversations } = withTicks(agent, "read")!;
		const author = { kind: "plugin", plugin: ids.plugin("beowulf.swarm"), name: "Test" } as const;
		const control = await ctx.get(SessionControl, { session: sessionOf(workspace) });
		await control.send({ text: "Go.", author, requestId: "go", whenBusy: "steer" }, ctx);
		// By name: a subagent that works may come first in the list.
		const answered = ({ rows }: { rows: readonly { name: string; run: { kind: string } }[] }) =>
			rows.some(({ name, run }) => name === "main" && run.kind === "idle");
		await until(conversations, answered, within("the first answer", ctx));
		return workspace;
	}, context);
}

/** What only a person may call. */
const PEOPLE = ["approve", "decideWorkflow", "decideStage", "dropChange", "hideKept"];

export type Act = readonly [method: string, args: unknown];

/** Calls `thing`'s methods, one after the other: a person's as the owner, the agents' as server code. */
export async function act(workspace: WorkspaceId, thing: SwarmId, acts: readonly Act[]): Promise<void> {
	const server = caseServer();
	const person = await server.client(await owner(server, context), context);
	for (const [method, args] of acts) {
		const by = PEOPLE.includes(method) ? person : server.host;
		await by.root(async (ctx) => {
			const ref = await ctx.get(SwarmKind.contract, { workspace, thing });
			const calls = { ...withTicks(ref, "work"), ...withTicks(ref, "decide") } as unknown as Readonly<
				Record<string, (args: unknown, ctx: unknown) => Promise<unknown>>
			>;
			await calls[method]!(args, ctx);
		}, context);
	}
}
