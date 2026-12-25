// The commands of a check, run through the calling agent's own bash tool: what withholds or blocks bash for the agent
// (a switch, a subagent's tools, a plugin's beforeTool) holds for them too.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";

export const CHECK_TIMEOUT_S = 600;

/** Runs a command in a folder. `code` is null when it ran out of time. */
export type Shell = (command: string, folder: string) => Promise<{ code: number | null; output: string }>;

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The agent's bash as a `Shell`; it throws where bash did not run the command, which says nothing about the commit. */
export const agentShell =
	(api: Pick<ToolExecutionApi, "executeTool">, context: Context): Shell =>
	async (command, folder) => {
		const args = { command: `cd ${quoted(folder)} || exit\n${command}`, timeout: CHECK_TIMEOUT_S };
		const { structuredOutput, diagnostics } = await api.executeTool("bash", args, context);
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
