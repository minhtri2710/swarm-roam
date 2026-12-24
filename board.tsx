// The board: a swarm's plan to approve or edit, its members, tasks with their last check, the merged result and notes.
import { Button, Checkbox, ControlAndLabel, Heading, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import type { SubagentRow } from "@earendil-works/pi-roam/v1/sessions";
import { ErrorLine, type ThingViewProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { SubagentPane } from "@earendil-works/pi-roam/v1/web/subagents";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useState } from "react";
import styles from "./board.module.css";
import type { Member, PlanMember, SwarmKind, SwarmState, Task, Verdict } from "./contract.ts";
import { messages } from "./messages.ts";

export const BOARD_READ = ["swarm"] as const;
const AGENT_READ = ["subagents"] as const;

type Props = ThingViewProps<typeof SwarmKind, typeof BOARD_READ>;
const short = (sha: string) => sha.slice(0, 7);

export function Board({ held, workspace }: Props) {
	const { swarm } = held.data;
	const { t } = useMessages(messages);
	const agent = useSessionAgent(sessionOf(workspace), AGENT_READ);
	const subagents = agent.kind === "ready" ? agent.held.data.subagents.rows : [];
	const [editing, setEditing] = useState(false);
	const decide = swarm.finished === undefined ? held.can.decide : undefined;
	if (editing && decide !== undefined)
		return <PlanForm decide={decide} key={swarm.revision} onDone={() => setEditing(false)} swarm={swarm} />;
	return (
		<Stack className={styles.board} gap="medium" data-swarm-board="">
			<Section title={t("goal")}>
				<Text className={styles.text}>{swarm.goal}</Text>
				<Text data-swarm-state="">
					{swarm.finished !== undefined ? t("finished") : swarm.approved ? t("running") : t("draft")}
				</Text>
				{swarm.finished === undefined ? null : <Text className={styles.text}>{swarm.finished}</Text>}
				{decide === undefined ? null : (
					<Actions decide={decide} onEdit={() => setEditing(true)} subagents={subagents} swarm={swarm} />
				)}
			</Section>
			<Section title={t("members")}>
				{swarm.members.map((member) => (
					<MemberRow key={member.name} member={member} row={subagents.find(({ name }) => name === member.name)} />
				))}
			</Section>
			<Section title={t("tasks")}>
				{swarm.tasks.length === 0 ? <Text className={styles.faded}>{t("noTasks")}</Text> : null}
				{swarm.tasks.map((task) => (
					<TaskRow key={task.id} task={task} />
				))}
			</Section>
			{swarm.integration === undefined ? null : (
				<Section title={t("merged")}>
					<Text>{swarm.integration.branch}</Text>
					{swarm.integration.verdict === undefined ? (
						<Text className={styles.faded}>{t("unchecked", short(swarm.integration.sha))}</Text>
					) : (
						<Check verdict={swarm.integration.verdict} />
					)}
				</Section>
			)}
			{swarm.notes.length === 0 ? null : (
				<Section title={t("notes")}>
					{swarm.notes.toReversed().map(({ by, at, text }) => (
						<Text className={styles.text} key={`${at}:${by}:${text}`}>
							<strong>{by}</strong> {text}
						</Text>
					))}
				</Section>
			)}
		</Stack>
	);
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
	return (
		<Stack gap="small">
			<Heading level={2} size={4}>
				{title}
			</Heading>
			{children}
		</Stack>
	);
}

type Decide = NonNullable<Props["held"]["can"]["decide"]>;

function Actions({
	swarm,
	decide,
	subagents,
	onEdit,
}: {
	readonly swarm: SwarmState;
	readonly decide: Decide;
	readonly subagents: readonly SubagentRow[];
	readonly onEdit: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(decide);
	const { revision } = swarm;
	const conversations = subagents
		.filter(({ name }) => swarm.members.some((member) => member.started && member.name === name))
		.map(({ conversation }) => conversation);
	return (
		<>
			<div className={styles.actions}>
				{swarm.approved ? (
					<Button
						hierarchy="secondary"
						onClick={() => void action.run((ctx) => decide.stop({ conversations }, ctx))}
						pending={action.pending}
					>
						{t("stop")}
					</Button>
				) : (
					<Button
						onClick={() => void action.run((ctx) => decide.approve({ revision }, ctx))}
						pending={action.pending}
					>
						{t("approve")}
					</Button>
				)}
				<Button disabled={action.pending} hierarchy="tertiary" onClick={onEdit}>
					{t("edit")}
				</Button>
			</div>
			<ErrorLine text={action.error} />
		</>
	);
}

/** The plan to edit: a member that has started stays as it is. */
function PlanForm({
	swarm,
	decide,
	onDone,
}: {
	readonly swarm: SwarmState;
	readonly decide: Decide;
	readonly onDone: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(decide);
	const [goal, setGoal] = useState(swarm.goal);
	const [members, setMembers] = useState(swarm.members);
	const change = (name: string, to: Partial<Member>) =>
		setMembers((now) => now.map((member) => (member.name === name ? { ...member, ...to } : member)));
	const save = async () => {
		const plan = { goal, members: members.map(planMember) };
		const saved = await action.run((ctx) => decide.edit({ revision: swarm.revision, plan }, ctx));
		if (saved.kind === "done") onDone();
	};
	return (
		<Stack className={styles.board} gap="medium" data-swarm-plan="">
			<ControlAndLabel label={t("goal")}>
				<TextArea onValueChange={setGoal} value={goal} />
			</ControlAndLabel>
			{members.map(({ name, brief, worktree, verifier, started }) => (
				<Stack gap="small" key={name}>
					<ControlAndLabel label={t("briefOf", name)}>
						<TextArea
							disabled={started}
							onValueChange={(value: string) => change(name, { brief: value })}
							rows={6}
							value={brief}
						/>
					</ControlAndLabel>
					{started ? null : (
						<div className={styles.actions}>
							{verifier ? null : (
								// biome-ignore lint/a11y/noLabelWithoutControl: the checkbox inside is the control
								<label className={styles.actions}>
									<Checkbox.Root
										checked={worktree ?? false}
										onCheckedChange={(checked) => change(name, { worktree: checked })}
									>
										<Checkbox.Indicator />
									</Checkbox.Root>
									{t("ownWorktree")}
								</label>
							)}
							<Button
								density="compact"
								hierarchy="tertiary"
								onClick={() => setMembers((now) => now.filter((member) => member.name !== name))}
							>
								{t("remove", name)}
							</Button>
						</div>
					)}
				</Stack>
			))}
			<div className={styles.actions}>
				<Button
					disabled={goal.trim() === "" || members.some(({ brief }) => brief.trim() === "")}
					onClick={() => void save()}
					pending={action.pending}
				>
					{t("save")}
				</Button>
				<Button hierarchy="tertiary" onClick={onDone}>
					{t("cancel")}
				</Button>
			</div>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

const planMember = ({ name, brief, model, worktree, verifier }: Member): PlanMember => ({
	name,
	brief,
	...(model === undefined ? {} : { model }),
	...(worktree ? { worktree } : {}),
	...(verifier ? { verifier } : {}),
});

const RUN_WORDS = { busy: "stateBusy", idle: "stateIdle", failed: "stateFailed", stopped: "stateStopped" } as const;

function MemberRow({ member, row }: { readonly member: Member; readonly row: SubagentRow | undefined }) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const words = [
		t(member.started && row !== undefined ? RUN_WORDS[row.run.kind] : "stateNew"),
		...(member.verifier ? [t("verifier")] : []),
		member.branch ?? t(member.worktree ? "ownBranch" : "sharedFolder"),
		...(member.model === undefined ? [] : [member.model.model]),
	];
	return (
		<div className={styles.row} data-swarm-member={member.name}>
			<div className={styles.line}>
				<Text>
					<strong>{member.name}</strong> <span className={styles.faded}>{words.join(" · ")}</span>
				</Text>
				{side === undefined || row === undefined || !member.started ? null : (
					<Button
						aria-label={t("open", member.name)}
						density="compact"
						hierarchy="tertiary"
						onClick={() => side.open(SubagentPane, row.conversation)}
					>
						{t("open", member.name)}
					</Button>
				)}
			</div>
			<details open={!member.started}>
				<summary>{t("brief")}</summary>
				<Text className={styles.text}>{member.brief}</Text>
			</details>
		</div>
	);
}

const STATUS_WORDS = {
	open: "statusOpen",
	in_progress: "statusWorking",
	blocked: "statusBlocked",
	done: "statusDone",
} as const;

function TaskRow({ task }: { readonly task: Task }) {
	const { t } = useMessages(messages);
	const words = [
		t(STATUS_WORDS[task.status]),
		task.owner,
		...(task.parent === undefined ? [] : [t("partOf", task.parent)]),
		...(task.after === undefined || task.after.length === 0 ? [] : [t("after", task.after.join(", "))]),
	];
	return (
		<div className={styles.row} data-swarm-task={task.id}>
			<Text>
				<strong>{task.id}</strong> {task.title}
			</Text>
			<Text className={styles.faded}>{words.join(" · ")}</Text>
			{task.verdict === undefined ? null : <Check verdict={task.verdict} />}
			{task.notice === undefined ? null : <Text className={styles.text}>{task.notice.split("\n")[0]}</Text>}
		</div>
	);
}

/** A check's result, and for a failed one what failed. */
function Check({ verdict }: { readonly verdict: Verdict }) {
	const { t } = useMessages(messages);
	const { pass, sha, by, summary, command, exitCode, output } = verdict;
	const failure = [
		summary,
		...(command === undefined ? [] : [`$ ${command}${typeof exitCode === "number" ? ` (exit ${exitCode})` : ""}`]),
		output,
	].filter(Boolean);
	return (
		<>
			<Text className={pass ? styles.passed : styles.failed}>{t(pass ? "passed" : "failed", short(sha), by)}</Text>
			{pass || failure.length === 0 ? null : (
				<details>
					<summary>{t("details")}</summary>
					<pre className={styles.output}>{failure.join("\n")}</pre>
				</details>
			)}
		</>
	);
}
