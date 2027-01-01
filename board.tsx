// The board: a swarm's goal and state above its tabs: its tasks, merged result and posts; its members;
// the graph; and its changes once it has any.
import { Button, Checkbox, ControlAndLabel, Stack, Tabs, Text, TextArea } from "@earendil-works/elanor-react";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import type { SubagentRow } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	plugin,
	type ThingViewProps,
	useAction,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { SubagentPane } from "@earendil-works/pi-roam/v1/web/subagents";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Bee, type BeeState, beeOf, coordinatorBee } from "./bee.tsx";
import styles from "./board.module.css";
import { Changes, hasChanges, waitingIn } from "./changes-tab.tsx";
import {
	COORDINATOR,
	type Member,
	type Note,
	type SwarmKind,
	type SwarmState,
	type Task,
	type Verdict,
} from "./contract.ts";
import { Graph } from "./graph.tsx";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";
import { planned } from "./src/plan.ts";

export const BOARD_READ = ["swarm", "flow"] as const;
const AGENT_READ = ["subagents", "conversations", "main"] as const;

type Props = ThingViewProps<typeof SwarmKind, typeof BOARD_READ>;
const short = (sha: string) => sha.slice(0, 7);
/** The tasks that are not done, in the order the board shows them. */
const LEFT = ["blocked", "in_progress", "open"] as const;

type PlanDraft = Pick<SwarmState, "revision" | "goal" | "members">;
/** What was changed in a swarm's plan form and neither saved nor cancelled: an update of the plugin draws the board anew. */
const PlanDrafts = plugin(swarmPlugin.name).pageSlot<PlanDraft | null>("plan-draft", { initial: null });
/** The tab picked on a swarm's board. The card of a change or a workflow picks the one that has it. */
export const BoardTab = plugin(swarmPlugin.name).pageSlot<string | null>("board-tab", { initial: null });

export function Board({ held, thing, workspace }: Props) {
	const { swarm, flow } = held.data;
	const { t } = useMessages(messages);
	const agent = useSessionAgent(sessionOf(workspace), AGENT_READ);
	const session = agent.kind === "ready" ? agent.held.data : undefined;
	const subagents = session?.subagents.rows ?? [];
	const side = useSessionSide();
	const [draftPlan, setDraftPlan] = usePageSlot(PlanDrafts, thing);
	const [editing, setEditing] = useState(draftPlan !== null);
	const [edited, setEdited] = useState(false);
	const stateLine = useRef<HTMLParagraphElement>(null);
	const [picked, setPicked] = usePageSlot(BoardTab, thing);
	/** How often the goal was opened or folded: what is below it moves. */
	const [folds, setFolds] = useState(0);
	// The tabs move up to where Approve or Show less was: a second press of a double one picks none.
	const slid = useTooSoon(`${swarm.approved} ${folds}`, false);
	const decide = swarm.finished === undefined ? held.can.decide : undefined;
	const edit = (on: boolean) => {
		setEditing(on);
		setEdited(!on);
		if (!on) setDraftPlan(null);
	};
	if (editing && decide !== undefined)
		return (
			<PlanForm decide={decide} draft={draftPlan} onDone={() => edit(false)} onDraft={setDraftPlan} swarm={swarm} />
		);

	const main = session?.conversations.rows.find(({ conversation }) => conversation === session.main);
	const rowOf = (name: string) =>
		swarm.members.some((member) => member.started && member.name === name)
			? subagents.find((row) => row.name === name)
			: undefined;
	const bee = (name: string): Shown => {
		if (name === COORDINATOR) return { name, state: coordinatorBee(swarm, main?.run.kind) };
		const row = rowOf(name);
		return {
			name,
			state: beeOf(swarm, row?.run.kind),
			open: side === undefined || row === undefined ? undefined : () => side.open(SubagentPane, row.conversation),
		};
	};
	const draft = !swarm.approved && swarm.finished === undefined;
	const working = swarm.members.filter(({ name }) => rowOf(name)?.run.kind === "busy").length;
	const waiting = draft ? (
		<Text className={`${styles.faded} ${styles.waiting}`} ref={stateLine} tabIndex={-1}>
			{t("draft")}
		</Text>
	) : null;
	const left = LEFT.flatMap((status) => swarm.tasks.filter((task) => task.status === status));
	const done = swarm.tasks.filter(({ status }) => status === "done");
	const changes = hasChanges(flow);
	return (
		<div className={styles.board} data-swarm-board="">
			<div className={styles.head}>
				<Bee crowned large state={bee(COORDINATOR).state} />
				<Fold lines={2} onFold={() => setFolds(folds + 1)} text={swarm.goal} />
				<div className={styles.now}>
					<Text
						className={`${styles.faded} ${styles.state}`}
						data-swarm-state=""
						ref={draft ? undefined : stateLine}
						tabIndex={-1}
					>
						{swarm.finished !== undefined
							? t("finished")
							: session === undefined
								? swarm.approved && t("running")
								: t("working", working, swarm.members.length)}
					</Text>
					{decide === undefined ? (
						waiting
					) : (
						<Actions
							decide={decide}
							edited={edited}
							folds={folds}
							onEdit={() => edit(true)}
							onGone={() => stateLine.current?.focus()}
							subagents={subagents}
							swarm={swarm}
							waiting={waiting}
							working={working > 0}
						/>
					)}
					{swarm.finished === undefined ? null : (
						<div className={styles.result}>
							<Fold lines={2} text={swarm.finished} />
						</div>
					)}
				</div>
			</div>
			<Tabs.Root
				className={styles.tabs}
				onValueChange={(tab, { event }) => {
					if (!slid(event)) setPicked(tab);
				}}
				value={(picked === "changes" && !changes ? null : picked) ?? (draft ? "members" : "board")}
			>
				<Tabs.List aria-label={t("kindTitle")}>
					<Tabs.Tab value="board">{t("board")}</Tabs.Tab>
					<Tabs.Tab value="members">{t("members")}</Tabs.Tab>
					<Tabs.Tab value="graph">{t("graph")}</Tabs.Tab>
					{/* Last: it comes and goes, and moves no other. */}
					{changes ? (
						<Tabs.Tab value="changes">{t("changes", decide === undefined ? 0 : waitingIn(flow))}</Tabs.Tab>
					) : null}
					<Tabs.Indicator />
				</Tabs.List>
				<Tabs.Panel className={styles.panel} value="board">
					{left.map((task) => (
						<TaskRow key={task.id} task={task} />
					))}
					{done.length === 0 ? null : (
						<details>
							<summary>{t("tasksDone", done.length)}</summary>
							{done.map((task) => (
								<TaskRow key={task.id} task={task} />
							))}
						</details>
					)}
					{swarm.integration === undefined ? null : (
						<div>
							<Text>{t("merged", swarm.integration.branch)}</Text>
							{swarm.integration.verdict === undefined ? (
								<Text className={styles.faded}>{t("unchecked", short(swarm.integration.sha))}</Text>
							) : (
								<Check verdict={swarm.integration.verdict} />
							)}
						</div>
					)}
					{swarm.notes.length === 0 ? <Text className={styles.faded}>{t("noPosts")}</Text> : null}
					{swarm.notes.toReversed().map((note) => (
						<Post bee={bee} key={note.n} note={note} />
					))}
				</Tabs.Panel>
				<Tabs.Panel className={styles.panel} value="members">
					<Row shown={bee(COORDINATOR)} />
					{swarm.members.map((member) => (
						<MemberRow key={member.name} member={member} shown={bee(member.name)} />
					))}
				</Tabs.Panel>
				<Tabs.Panel className={styles.panel} value="graph">
					<Graph
						names={[COORDINATOR, ...swarm.members.map(({ name }) => name)]}
						node={(name) => <Portrait shown={bee(name)} withName />}
						notes={swarm.notes}
					/>
				</Tabs.Panel>
				{changes ? (
					<Tabs.Panel className={styles.panel} value="changes">
						<Changes decide={decide} flow={flow} hides={held.can.decide} />
					</Tabs.Panel>
				) : null}
			</Tabs.Root>
		</div>
	);
}

/** Who is shown: what it does now, and what opens its conversation where there is one to open. */
type Shown = { readonly name: string; readonly state: BeeState; readonly open?: (() => void) | undefined };

const STATE_WORDS = {
	working: "stateBusy",
	idle: "stateIdle",
	approval: "stateApproval",
	failed: "stateFailed",
	stopped: "stateStopped",
	new: "stateNew",
} as const;

function Name({ shown: { name, open } }: { readonly shown: Shown }) {
	const { t } = useMessages(messages);
	if (open === undefined) return <strong>@{name}</strong>;
	return (
		<button aria-label={t("open", name)} className={styles.opener} onClick={open} type="button">
			<strong>@{name}</strong>
		</button>
	);
}

/** A bee with its state in words; a press on the bee does what one on the name does, which the keyboard reaches. */
function Portrait({ shown, withName }: { readonly shown: Shown; readonly withName?: boolean }) {
	const { t } = useMessages(messages);
	const bee = <Bee crowned={shown.name === COORDINATOR} state={shown.state} />;
	return (
		<div className={styles.portrait}>
			{shown.open === undefined ? (
				bee
			) : (
				<button aria-hidden="true" className={styles.opener} onClick={shown.open} tabIndex={-1} type="button">
					{bee}
				</button>
			)}
			{withName ? <Name shown={shown} /> : null}
			<span className={styles.faded}>{t(STATE_WORDS[shown.state])}</span>
		</div>
	);
}

function Row({
	shown,
	words = [],
	children,
}: {
	readonly shown: Shown;
	readonly words?: readonly string[];
	readonly children?: ReactNode;
}) {
	return (
		<div className={styles.row} data-swarm-member={shown.name}>
			<Portrait shown={shown} />
			<div>
				<Text>
					<Name shown={shown} /> <span className={styles.faded}>{words.join(" · ")}</span>
				</Text>
				{children}
			</div>
		</div>
	);
}

function Post({ note, bee }: { readonly note: Note; readonly bee: (name: string) => Shown }) {
	const { t } = useMessages(messages);
	const { n, by, to, at, text } = note;
	return (
		<div className={styles.row} data-swarm-post={n}>
			<Portrait shown={bee(by)} />
			<div>
				<div className={styles.line}>
					<Text>
						<Name shown={bee(by)} />
						{to.length === 0 ? null : " →"}
						{to.map((name) => (
							<span key={name}>
								{" "}
								<Name shown={bee(name)} />
							</span>
						))}
					</Text>
					<Text className={styles.faded}>
						#{n} ·{" "}
						<time dateTime={new Date(at).toISOString()} title={t("when", at)}>
							{t("clock", at)}
						</time>
					</Text>
				</div>
				<Fold text={text} />
			</div>
		</div>
	);
}

/** A text, one that is longer cut after `lines` lines until opened. */
export function Fold({
	text,
	lines = 4,
	onFold,
}: {
	readonly text: string;
	readonly lines?: number;
	readonly onFold?: () => void;
}) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const [long, setLong] = useState(false);
	const shown = useRef<HTMLParagraphElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another text is measured again
	useLayoutEffect(() => {
		const at = shown.current;
		if (open || at === null) return;
		const measure = () => setLong(at.scrollHeight > at.clientHeight + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(at);
		// Another font can make more lines of it in a box that stays as high.
		document.fonts.addEventListener("loadingdone", measure);
		return () => {
			observer.disconnect();
			document.fonts.removeEventListener("loadingdone", measure);
		};
	}, [open, text]);
	return (
		<div>
			<Text className={`${styles.text} ${open ? "" : styles.folded}`} ref={shown} style={{ WebkitLineClamp: lines }}>
				{text}
			</Text>
			{long ? (
				<Button
					aria-expanded={open}
					className={styles.more}
					density="compact"
					hierarchy="tertiary"
					onClick={() => {
						setOpen(!open);
						onFold?.();
					}}
				>
					{t(open ? "less" : "more")}
				</Button>
			) : null}
		</div>
	);
}

export type Decide = NonNullable<Props["held"]["can"]["decide"]>;

/** After a change of what the buttons offer, a second press of a double one may still come: it was meant for before. */
const CALM_MS = 800;

/** Whether a press comes too soon after `offer` changed on the page, or (`first`) first showed. Nothing shows it. */
function useTooSoon(offer: string, first = true) {
	const changed = useRef(first ? 0 : undefined);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the time of each change of the offer
	useLayoutEffect(() => {
		changed.current = changed.current === undefined ? Number.NEGATIVE_INFINITY : performance.now();
	}, [offer]);
	return (event: { readonly timeStamp: number }) => event.timeStamp - (changed.current ?? 0) < CALM_MS;
}

function Actions({
	swarm,
	decide,
	subagents,
	working,
	waiting,
	edited,
	folds,
	onEdit,
	onGone,
}: {
	readonly swarm: SwarmState;
	readonly decide: Decide;
	readonly subagents: readonly SubagentRow[];
	/** Whether a member works now, also while the plan waits for approval. */
	readonly working: boolean;
	/** What says that the plan waits, beside Approve. */
	readonly waiting: ReactNode;
	/** The plan's form was just closed: the keyboard goes on from the button that opened it. */
	readonly edited: boolean;
	/** Changes when the goal above was opened or folded, which moves the buttons. */
	readonly folds: number;
	readonly onEdit: () => void;
	/** The button pressed last is gone, and the keyboard's place with it. */
	readonly onGone: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(decide);
	const { revision } = swarm;
	const pressed = useRef<HTMLElement>(null);
	const stops = swarm.approved || working;
	const tooSoon = useTooSoon(`${swarm.approved} ${stops} ${folds}`);
	// Only an approval is of a revision: Stop works however often the agent changes the plan.
	const unread = useTooSoon(String(revision));
	const press = (step: Parameters<typeof action.run>[0]) => (event: MouseEvent<HTMLElement>) => {
		if (tooSoon(event)) return;
		pressed.current = event.currentTarget;
		void action.run(step);
	};
	useLayoutEffect(() => {
		if (pressed.current === null || pressed.current.isConnected) return;
		pressed.current = null;
		if (document.activeElement === document.body) onGone();
	});
	const conversations = subagents
		.filter(({ name }) => swarm.members.some((member) => member.started && member.name === name))
		.map(({ conversation }) => conversation);
	return (
		<>
			{/* Edit is last, at the edge, and Approve below: neither moves the others when it comes or goes. */}
			<div className={styles.buttons}>
				{stops ? (
					<Button
						hierarchy="secondary"
						onClick={press((ctx) => decide.stop({ conversations }, ctx))}
						pending={action.pending}
					>
						{t("stop")}
					</Button>
				) : null}
				<Button
					autoFocus={edited}
					className={styles.edit}
					disabled={action.pending}
					hierarchy="tertiary"
					onClick={(event) => {
						if (!tooSoon(event)) onEdit();
					}}
				>
					{t("edit")}
				</Button>
			</div>
			{swarm.approved ? null : (
				<div className={styles.actions}>
					<Button
						onClick={(event) => {
							if (!unread(event)) press((ctx) => decide.approve({ revision }, ctx))(event);
						}}
						pending={action.pending}
					>
						{t("approve")}
					</Button>
					{waiting}
				</div>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}

/** The plan to edit: a member that has started stays as it is. */
function PlanForm({
	swarm,
	draft,
	decide,
	onDraft,
	onDone,
}: {
	readonly swarm: SwarmState;
	readonly draft: PlanDraft | null;
	readonly decide: Decide;
	readonly onDraft: (change: (now: PlanDraft | null) => PlanDraft) => void;
	readonly onDone: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(decide);
	// The plan as it was opened: one changed meanwhile refuses the save, and what was typed stays to be copied.
	const [opened] = useState<PlanDraft>({ revision: swarm.revision, goal: swarm.goal, members: swarm.members });
	const { revision, goal, members } = draft ?? opened;
	const setGoal = (goal: string) => onDraft((now) => ({ ...(now ?? opened), goal }));
	const setMembers = (to: (members: PlanDraft["members"]) => PlanDraft["members"]) =>
		onDraft((now) => ({ ...(now ?? opened), members: to((now ?? opened).members) }));
	const form = useRef<HTMLDivElement>(null);
	const removed = useRef<number>(undefined);
	// What is left slides into the place of a member removed.
	const tooSoon = useTooSoon(String(members.length));
	const [before] = useState(members.length);
	const slid = (event: { readonly timeStamp: number }) => members.length < before && tooSoon(event);
	useLayoutEffect(() => {
		if (removed.current === undefined) return;
		const left = form.current!.querySelectorAll<HTMLElement>("[data-swarm-remove]");
		(left[removed.current] ?? left[left.length - 1] ?? form.current!.querySelector("textarea"))?.focus({
			preventScroll: true,
		});
		removed.current = undefined;
	});
	const remove = (event: MouseEvent<HTMLElement>, name: string) => {
		if (tooSoon(event)) return;
		const buttons = [...form.current!.querySelectorAll("[data-swarm-remove]")];
		removed.current = buttons.indexOf(event.currentTarget);
		setMembers((now) => now.filter((member) => member.name !== name));
	};
	const change = (name: string, to: Partial<Member>) =>
		setMembers((now) => now.map((member) => (member.name === name ? { ...member, ...to } : member)));
	const save = async () => {
		const plan = { goal, members: members.map(planned) };
		const saved = await action.run((ctx) => decide.edit({ revision, plan }, ctx));
		if (saved.kind === "done") onDone();
	};
	return (
		<Stack align="stretch" className={styles.board} data-swarm-plan="" gap="medium" ref={form}>
			<ControlAndLabel label={t("goal")}>
				<TextArea autoFocus onValueChange={setGoal} value={goal} />
			</ControlAndLabel>
			{members.map(({ name, brief, worktree, verifier, started }) => (
				<Stack align="stretch" gap="small" key={name}>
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
								<label className={`${styles.actions} ${styles.check}`}>
									<Checkbox.Root
										checked={worktree ?? false}
										onCheckedChange={(checked, { event }) => {
											if (!slid(event)) change(name, { worktree: checked });
										}}
									>
										<Checkbox.Indicator />
									</Checkbox.Root>
									{t("ownWorktree")}
								</label>
							)}
							<Button
								data-swarm-remove=""
								density="compact"
								hierarchy="tertiary"
								onClick={(event) => remove(event, name)}
							>
								{t("remove", name)}
							</Button>
						</div>
					)}
				</Stack>
			))}
			<ErrorLine text={action.error} />
			<div className={styles.actions}>
				<Button
					disabled={goal.trim() === "" || members.some(({ brief }) => brief.trim() === "")}
					onClick={(event) => {
						if (!slid(event)) void save();
					}}
					pending={action.pending}
				>
					{t("save")}
				</Button>
				<Button
					hierarchy="tertiary"
					onClick={(event) => {
						if (!slid(event)) onDone();
					}}
				>
					{t("cancel")}
				</Button>
			</div>
		</Stack>
	);
}

function MemberRow({ member, shown }: { readonly member: Member; readonly shown: Shown }) {
	const { t } = useMessages(messages);
	const words = [
		...(member.verifier ? [t("verifier")] : []),
		member.branch ?? t(member.worktree ? "ownBranch" : "sharedFolder"),
		...(member.model !== undefined
			? [member.model.model]
			: member.level !== undefined
				? [t("level", member.level)]
				: []),
	];
	return (
		<Row shown={shown} words={words}>
			<details open={!member.started}>
				<summary>{t("brief")}</summary>
				<Text className={styles.text}>{member.brief}</Text>
			</details>
		</Row>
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
		<div className={styles.task} data-swarm-task={task.id}>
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
