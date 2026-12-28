// A Pi of its own, for tests that kill it or its worker: an approved stage whose command waits, then would push. Prints one
// line of JSON once the command runs. Arguments: the data folder, the repository, the name of the file the command writes;
// "copy": the stage needs no approval, and what writes the file is the test's own `cp`.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type Stage, SwarmKind } from "../contract.ts";

const [dataDir, repo, out, copy] = process.argv.slice(2) as [string, string, string, string?];
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const T = "tools.beowulf__swarm__swarm__";
const command = `echo "$PPID $(pwd -P)" > '${out}'; sleep 25; git push -q origin HEAD:refs/heads/pushed`;
const stages: Stage[] = [
	{ name: "Push", by: "anyone", commands: [command], waits: true, approval: copy === undefined, onFail: "retry" },
];
const plan = { goal: "Push it", members: [{ name: "vera", brief: "Wait", verifier: true }] };

// A test that waits for the line hears why there is none.
const late = setTimeout(() => {
	console.error("The command did not run in 50 s");
	process.exit(1);
}, 50_000);
const t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER], dataDir }, context);
const owner = await machineOwner(t, context);
const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
const again = (what: string) =>
	`for (let i = 0; ; i++) try { ${what}; break; } catch (error) { if (i > 80) throw error; await tools.bash({ command: "sleep 0.25" }); }`;
const script = [
	callAnswer("codemode", {
		code: `const { swarm } = await ${T}plan(${JSON.stringify(plan)});
store("swarm", swarm);
await ${T}workflow({ swarm, propose: ${JSON.stringify({ name: "Release", stages, why: "So" })} });`,
	}),
	"Planned.",
	callAnswer("codemode", {
		code: `const swarm = load("swarm");
${again(`await ${T}change({ swarm, title: "One", folder: ${JSON.stringify(repo)} })`)}
const { commits } = await ${T}change({ swarm, change: 1, commit: "HEAD" });
${again(`await ${T}stage({ swarm, change: 1, stage: "Push", commit: commits[0].sha })`)}`,
	}),
	"Done.",
];
const provider = await testModelProvider(t, { workspace: pi, by: owner, script }, context);
const by = { kind: "person", person: owner.person } as const;
const session = await t.host.root(async (ctx) => {
	const input = { model: { provider, model: ids.model("faux-1"), thinking: "off" as const }, location: undefined };
	const args = { workspace: pi, name: "Swarm", input: { model: input.model }, by };
	return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, args, ctx)).workspace);
}, context);

await (await t.client(owner, context)).root(async (ctx: Ctx<PiRoamPrincipal>) => {
	const agents = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [agent] = (await until(agents.list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
	const { main } = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, agent!)! });
	const conversation = (await until(main, (key) => key !== null, within("the conversation", ctx)))!;
	const send = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send")!;
	await send.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	const things = await ctx.get(ThingsList, { workspace: session, kind: SwarmKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the swarm", ctx))).rows;
	const thing = idOf(SwarmKind, row!)!;
	const ref = await ctx.get(SwarmKind.contract, { workspace: session, thing });
	const [read, decide] = [withTicks(ref, "read")!, withTicks(ref, "decide")!];
	await until(read.flow, ({ workflows }) => workflows.length > 0, within("the workflow", ctx));
	await decide.decideWorkflow({ name: "Release", version: 1, accept: true }, ctx);
	await decide.approve({ revision: read.swarm.value.revision }, ctx);
	if (copy === undefined) {
		const now = await until(
			read.flow,
			({ changes }) => changes[0]?.needs === "approval",
			within("the approval", ctx),
		);
		const { commits, folder } = now.changes[0]!;
		const { sha, pushes, settings } = commits[0]!;
		const target = { folder, pushes, settings, commands: [command] };
		await decide.decideStage(
			{ change: 1, stage: "Push", commit: sha, seen: 0, ...target, decision: "approved" },
			ctx,
		);
	}
	for (let i = 0; i < 300 && !existsSync(out); i++) await new Promise((done) => setTimeout(done, 100));
	if (!existsSync(out)) throw new Error(`The command never ran: ${JSON.stringify(read.flow.value.changes)}`);
	clearTimeout(late);
	process.stdout.write(`${JSON.stringify({ session, thing })}\n`);
}, context);
// Until it is killed.
setInterval(() => {}, 60_000);
