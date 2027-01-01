// The commands of a check, run through the calling agent's own bash tool: what withholds or blocks bash for the agent
// (a switch, a subagent's tools, a plugin's beforeTool) holds for them too. Only one that the Lane plugin holds back
// from bash goes through its tool instead.
import { type Context, sleep } from "@earendil-works/pi-roam/v1";
import type { ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { quoted as told } from "./prompts.ts";

export const CHECK_TIMEOUT_S = 600;

/** The Lane plugin's tool, which runs a command with bash once no other heavy one runs on the machine. */
export const LANE = "beowulf__lane__tools__run";

/**
 * Runs a command in a folder. `code` is null when it ran out of time. `gitDir`: of the stage's own repository, which has
 * its settings and gets a mark right before the command starts.
 */
export type Shell = (
	command: string,
	folder: string,
	gitDir?: string,
) => Promise<{ code: number | null; output: string }>;

/** What a stage's command leaves once it begins. Whoever makes a folder there first keeps it from ever beginning. */
export const markOf = (gitDir: string) => `${gitDir}/swarm-began`;
export const settingsOf = (gitDir: string) => `${gitDir}/swarm-settings`;

/**
 * Keeps the command that `mark` is for from ever beginning; false: it may have begun. So may one whose answer takes longer
 * than `ms`: the folder may be half removed by then, and with it the mark that the command left.
 */
export const keptBack = (env: NonNullable<ToolExecutionApi["env"]>, mark: string, ms: number, context: Context) =>
	Promise.race([
		env.createDir(mark, { recursive: false }, context).then(({ ok }) => ok),
		sleep(ms, context).then(() => false),
	]);

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Before a stage's command, a heavy one or a step of Swarm's own for a stage: the shell leads a process group of its own,
 * so a worker killed outright leaves it running, and its place in the line is free. This kills the group then. As the
 * Lane plugin does it.
 */
export const WATCHER =
	'(kill -0 "$PPID" && (while kill -0 "$PPID" && kill -0 "$$"; do sleep 1; done; kill -0 "$PPID" || ' +
	'kill -9 -- "-$$") &) </dev/null >/dev/null 2>&1\n';

/**
 * Before git runs for a stage: of the person's settings it reads only `settings`, and no variable of the environment
 * names others, or another repository. It runs no hook, whatever a command turns on, and replaces nothing. Without
 * `case`, which the Lane plugin doesn't read: it then knows neither the folder nor whether the command is heavy.
 */
export const onlyWith = (settings: string) => `unset $(env | LC_ALL=C awk -F= '/^GIT_[A-Za-z0-9_]*=/ &&
	$1 !~ /^GIT_(SSH|SSH_COMMAND|SSH_VARIANT|ASKPASS|TERMINAL_PROMPT|SSL_.*|AUTHOR_.*|COMMITTER_.*)$/ { print $1 }')
export GIT_CONFIG_GLOBAL=${quoted(settings)} GIT_CONFIG_SYSTEM=/dev/null GIT_ATTR_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 \\
	GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null \\
	GIT_CONFIG_KEY_1=core.attributesFile GIT_CONFIG_VALUE_1=/dev/null
`;

/** After a stage's command, in a subshell of its own: ends what it left running in the group. Twice, for one just begun. */
const ENDS = `
)
code=$?
for _ in 1 2; do
	kill -9 $(ps -A -o pid= -o pgid= | awk -v g=$$ '$2 == g && $1 != g { print $1 }') 2>/dev/null
done
exit $code`;

type How = { readonly timeout?: number; readonly heavy?: "own" | "lane" | undefined; readonly stage?: boolean };

/**
 * Whether the Lane plugin kept bash from running a heavy command. It alone knows which are heavy here, and its refusal
 * names the tool that runs them. Nothing ran then, so the command may be given to that tool.
 */
const sentToLane = (diagnostics: readonly { readonly code?: string; readonly message: string }[]) =>
	diagnostics.some(({ code, message }) => code === "blocked" && message.includes(LANE));

export const hasLane = async (api: Pick<ToolExecutionApi, "agent">, context: Context) =>
	(await api.agent(context)).callable.some(({ name }) => name === LANE);

/** The agent's bash as a `Shell`; it throws where bash did not run the command, which says nothing about the commit. */
export const agentShell =
	(
		api: Pick<ToolExecutionApi, "executeTool" | "agent">,
		context: Context,
		{ timeout = CHECK_TIMEOUT_S, heavy, stage = false }: How = {},
	): Shell =>
	async (command, folder, gitDir) => {
		// The settings go first when the folder is removed, and with it what keeps the command from beginning. ">|": a
		// shell may be set to overwrite nothing, and an earlier command of the stage left the mark.
		const mark =
			gitDir === undefined ? "" : `: >| ${quoted(markOf(gitDir))} && [ -f ${quoted(settingsOf(gitDir))} ] || exit\n`;
		const settings = onlyWith(gitDir === undefined ? "/dev/null" : settingsOf(gitDir));
		const body = stage ? `${settings}${mark}(\n${command}${ENDS}` : command;
		// The folder comes first: the Lane plugin reads there which workers fit, and in a check what the repository names heavy.
		const text = (watcher: string) => `cd ${quoted(folder)} || exit\n${watcher}${body}`;
		const inLane = () => api.executeTool(LANE, { command: text(""), timeout }, context);
		const inBash = () =>
			api.executeTool("bash", { command: text(heavy === "own" || stage ? WATCHER : ""), timeout }, context);
		let did = await (heavy === "lane" ? inLane() : inBash());
		if (heavy !== "lane" && sentToLane(did.diagnostics) && (await hasLane(api, context))) did = await inLane();
		const { structuredOutput, diagnostics } = did;
		const ran = structuredOutput as { exitCode?: unknown; output?: unknown } | undefined;
		if (typeof ran?.exitCode === "number") return { code: ran.exitCode, output: String(ran.output ?? "") };
		const why = diagnostics
			.filter(({ severity }) => severity === "error")
			.map(({ message }) => message)
			.join("\n");
		// A timeout is an error without a value. The call's duration doesn't tell it: a wait for a person's answer counts.
		if (/^Command timed out\b/m.test(why)) return { code: null, output: why };
		throw new Error(
			`Nothing was recorded: a check runs its commands with your bash tool, which gave no result for ${told(command, 2_000)}: ${why ? told(why, 2_000) : "no reason given"}`,
		);
	};
