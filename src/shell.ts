// The commands of a check, run through the calling agent's own bash tool: what withholds or blocks bash for the agent
// (a switch, a subagent's tools, a plugin's beforeTool) holds for them too.
import type { Context } from "@earendil-works/pi-roam/v1";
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

export const markOf = (gitDir: string) => `${gitDir}/swarm-began`;
export const settingsOf = (gitDir: string) => `${gitDir}/swarm-settings`;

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
 * names others, or another repository. It runs no hook, whatever a command turns on, and replaces nothing.
 */
export const onlyWith = (settings: string) => `for n in $(env | sed -n 's/^\\(GIT_[A-Za-z0-9_]*\\)=.*/\\1/p'); do
	case $n in
	GIT_SSH | GIT_SSH_COMMAND | GIT_SSH_VARIANT | GIT_ASKPASS | GIT_TERMINAL_PROMPT | GIT_SSL_* | GIT_AUTHOR_* | GIT_COMMITTER_*) ;;
	*) unset "$n" ;;
	esac
done
unset n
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

/** The agent's bash as a `Shell`; it throws where bash did not run the command, which says nothing about the commit. */
export const agentShell =
	(
		api: Pick<ToolExecutionApi, "executeTool">,
		context: Context,
		{ timeout = CHECK_TIMEOUT_S, heavy, stage = false }: How = {},
	): Shell =>
	async (command, folder, gitDir) => {
		const watcher = heavy === "own" || (stage && heavy !== "lane") ? WATCHER : "";
		const mark = gitDir === undefined ? "" : `: > ${quoted(markOf(gitDir))}\n`;
		const settings = onlyWith(gitDir === undefined ? "/dev/null" : settingsOf(gitDir));
		const run = `cd ${quoted(folder)} || exit\n${command}`;
		const args = { command: stage ? `${watcher}${settings}${mark}(\n${run}${ENDS}` : `${watcher}${run}`, timeout };
		const { structuredOutput, diagnostics } = await api.executeTool(heavy === "lane" ? LANE : "bash", args, context);
		const ran = structuredOutput as { exitCode?: unknown; output?: unknown } | undefined;
		if (typeof ran?.exitCode === "number") return { code: ran.exitCode, output: String(ran.output ?? "") };
		const why = diagnostics
			.filter(({ severity }) => severity === "error")
			.map(({ message }) => message)
			.join("\n");
		// A timeout is an error without a value. The call's duration doesn't tell it: a wait for a person's answer counts.
		if (/^Command timed out\b/m.test(why)) return { code: null, output: why };
		throw new Error(
			`Nothing was recorded: a check runs its commands with your bash tool, which didn't run ${told(command, 2_000)}: ${why ? told(why, 2_000) : "no reason given"}`,
		);
	};
