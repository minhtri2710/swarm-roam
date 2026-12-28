// The commands of a check, run through the calling agent's own bash tool: what withholds or blocks bash for the agent
// (a switch, a subagent's tools, a plugin's beforeTool) holds for them too.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";

export const CHECK_TIMEOUT_S = 600;

/** The Lane plugin's tool, which runs a command with bash once no other heavy one runs on the machine. */
export const LANE = "beowulf__lane__tools__run";

/** Runs a command in a folder. `code` is null when it ran out of time. `began`: a file made right before it starts. */
export type Shell = (
	command: string,
	folder: string,
	began?: string,
) => Promise<{ code: number | null; output: string }>;

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Before a stage's command or a heavy one: bash leads a process group of its own, so a worker killed outright leaves it
 * running, and its place in the line is free. This kills the group then. As the Lane plugin does it.
 */
const WATCHER =
	'(kill -0 "$PPID" && (while kill -0 "$PPID" && kill -0 "$$"; do sleep 1; done; kill -0 "$PPID" || ' +
	'kill -9 -- "-$$") &) </dev/null >/dev/null 2>&1\n';

/** Before a stage's command: git runs no hook, whatever the command or the person's own settings say, and replaces nothing. */
const NO_HOOKS =
	"n=$((GIT_CONFIG_COUNT)); export GIT_NO_REPLACE_OBJECTS=1 GIT_CONFIG_COUNT=$((n + 1)) " +
	'"GIT_CONFIG_KEY_$n=core.hooksPath" "GIT_CONFIG_VALUE_$n=/dev/null"; unset n\n';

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
	async (command, folder, began) => {
		const watcher = heavy === "own" || (stage && heavy !== "lane") ? WATCHER : "";
		const mark = began === undefined ? "" : `: > ${quoted(began)}\n`;
		const run = `cd ${quoted(folder)} || exit\n${command}`;
		const args = { command: stage ? `${watcher}${NO_HOOKS}${mark}(\n${run}${ENDS}` : `${watcher}${run}`, timeout };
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
			`Nothing was recorded: a check runs its commands with your bash tool, which didn't run "${command}": ${why || "no reason given"}`,
		);
	};
