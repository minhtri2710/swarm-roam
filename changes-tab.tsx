// The board's tab of changes: what a person decides first, then where each change stands on its way.
import { Button, ControlAndLabel, Text, TextArea } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	createContext,
	type MouseEvent,
	type ReactNode,
	use,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import styles from "./board.module.css";
import type { Decide } from "./board.tsx";
import type { ChangeView, Evidence, FlowView, Stage, Target, Workflow } from "./contract.ts";
import { messages } from "./messages.ts";
import { isPush, onlyPush } from "./src/changes.ts";
import { changedOnly, commandLines, compared, gapsIn, type Line, linesOf, plain } from "./src/lines.ts";

const short = (sha: string) => sha.slice(0, 7);
const needsPerson = ({ needs }: ChangeView) => needs === "approval" || needs === "decision";
const proposals = ({ workflows }: FlowView) => workflows.filter(({ status }) => status === "proposed");

export const hasChanges = (flow: FlowView) =>
	flow.changes.length > 0 || proposals(flow).length > 0 || flow.kept !== undefined;
/** How many things on the tab wait for a person. */
export const waitingIn = (flow: FlowView) => flow.changes.filter(needsPerson).length + proposals(flow).length;

const CALM_MS = 800;

/** How often the buttons are looked at for a move, and how long the page says that it took no press. */
const LOOK_MS = 100;
const SAID_MS = 3_000;

/** Where `row` is on the screen, and in all it scrolls with. */
function placeOf(row: HTMLElement) {
	const { left, top } = row.getBoundingClientRect();
	let [x, y] = [left, top];
	for (let up = row.parentElement; up !== null; up = up.parentElement) {
		x += up.scrollLeft;
		y += up.scrollTop;
	}
	return { screen: [left, top], page: [x, y] } as const;
}
const apart = (a: readonly number[], b: readonly number[]) => a.some((one, i) => Math.abs(one - b[i]!) >= 1);

/** When a row of the tab last went away or stopped offering buttons. */
const Gone = createContext<{ readonly current: number }>({ current: Number.NEGATIVE_INFINITY });

/**
 * The time for `Gone`; `offers`: the rows with buttons. At the end of its scrolling the page then gets shorter and the
 * browser scrolls back, which moves the other rows on the screen only, as a person's scrolling does. A new row starts no
 * pause: it blocks none that stays in its place.
 */
function useGone(offers: readonly string[]) {
	const gone = useRef(Number.NEGATIVE_INFINITY);
	const before = useRef(offers);
	useLayoutEffect(() => {
		if (before.current.some((one) => !offers.includes(one))) gone.current = performance.now();
		before.current = offers;
	});
	return gone;
}

/**
 * For the buttons in `place`: whether a press was meant for something else, since `offer` changed or the buttons moved less
 * than `CALM_MS` before it began, or while it was held. It measures the row, since a press makes the button itself larger
 * for a moment. `said`: the line that says so.
 */
function useSteady(offer: string) {
	const { t } = useMessages(messages);
	const gone = use(Gone);
	const place = useRef<HTMLDivElement>(null);
	const last = useRef<ReturnType<typeof placeOf>>(undefined);
	const moved = useRef(0);
	const offered = useRef(0);
	const began = useRef<{ readonly at: number; readonly button: Element | null; readonly key: boolean }>(undefined);
	const [refused, setRefused] = useState(0);
	const look = () => {
		const now = placeOf(place.current!);
		const before = last.current;
		// A person's scrolling moves them on the screen only, a list that grows above an anchored one in the page only.
		if (before === undefined || (apart(now.screen, before.screen) && apart(now.page, before.page)))
			moved.current = performance.now();
		last.current = now;
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: the time of each change of the offer
	useLayoutEffect(() => {
		offered.current = performance.now();
	}, [offer]);
	useLayoutEffect(look);
	// biome-ignore lint/correctness/useExhaustiveDependencies: it reads only what stays
	useEffect(() => {
		const timer = setInterval(look, LOOK_MS);
		const begins = (event: Event) => {
			const key = event.type === "keydown";
			if (key && (event as KeyboardEvent).repeat) return;
			look();
			const button = (event.target as Element).closest("button");
			began.current = { at: event.timeStamp, button, key };
		};
		const ends = (event: Event) => {
			const { button } = began.current ?? {};
			if (event.type === "pointercancel" || !button?.contains(event.target as Node)) began.current = undefined;
		};
		const heard = [
			["pointerdown", begins],
			["keydown", begins],
			["pointerup", ends],
			["pointercancel", ends],
		] as const;
		for (const [name, act] of heard) document.addEventListener(name, act, true);
		return () => {
			clearInterval(timer);
			for (const [name, act] of heard) document.removeEventListener(name, act, true);
		};
	}, []);
	useEffect(() => {
		if (refused === 0) return;
		const timer = setTimeout(() => setRefused(0), SAID_MS);
		return () => clearTimeout(timer);
	}, [refused]);
	const tooSoon = ({ timeStamp, detail, currentTarget }: MouseEvent) => {
		look();
		const start = began.current;
		began.current = undefined;
		// A screen reader's or a voice's click comes without a beginning.
		const own = start?.button === currentTarget && (start.key || detail !== 0) ? start : undefined;
		// The keyboard's press has no place, and neither has theirs.
		const since = detail === 0 ? offered.current : Math.max(offered.current, moved.current, gone.current);
		const soon = (own?.at ?? timeStamp) - since < CALM_MS;
		setRefused(soon ? timeStamp : 0);
		return soon;
	};
	const said = <output className={styles.said}>{refused === 0 ? "" : t("pressedTooSoon")}</output>;
	return { place, tooSoon, said };
}

/** Keeps the keyboard's place when the button it pressed is gone: on its change, or on the list. */
function useKept() {
	const list = useRef<HTMLDivElement>(null);
	const pressed = useRef<{ readonly button: Element; readonly row: string | undefined }>(undefined);
	useLayoutEffect(() => {
		const last = pressed.current;
		if (last === undefined || last.button.isConnected) return;
		pressed.current = undefined;
		if (document.activeElement !== document.body) return;
		const row = list.current!.querySelector<HTMLElement>(`[data-swarm-change="${last.row}"] summary`);
		row?.focus({ preventScroll: true });
		// One that is done or dropped is folded away.
		if (document.activeElement === document.body) list.current!.focus({ preventScroll: true });
	});
	const onClickCapture = ({ target }: MouseEvent) => {
		const button = (target as Element).closest("button");
		if (button === null) return;
		const row = button.closest<HTMLElement>("[data-swarm-change]")?.dataset.swarmChange;
		pressed.current = { button, row };
	};
	return { list, onClickCapture };
}

function KeptFolder({
	path,
	why,
	hides,
}: NonNullable<FlowView["kept"]>[number] & { readonly hides: Decide | undefined }) {
	const { t } = useMessages(messages);
	const action = useAction(hides);
	const { place, tooSoon, said } = useSteady(why);
	const press = (event: MouseEvent<HTMLElement>) => {
		if (!tooSoon(event)) void action.run((ctx) => hides!.hideKept({ path }, ctx));
	};
	const may = hides !== undefined && why === "away";
	return (
		<div className={styles.kept}>
			<code>{plain(path)}</code>
			<Text>{t("keptWhy", why)}</Text>
			{may ? <Text>{t("hideSays", plain(path))}</Text> : null}
			<div className={styles.actions} data-swarm-buttons="" ref={place}>
				{may ? (
					<>
						<Button hierarchy="secondary" onClick={press} pending={action.pending}>
							{t("hide")}
						</Button>
						{said}
					</>
				) : null}
			</div>
			<ErrorLine text={action.error} />
		</div>
	);
}

/** `hides`: also in a finished swarm, whose folders may still be there. */
export function Changes({
	flow,
	decide,
	hides,
}: {
	readonly flow: FlowView;
	readonly decide: Decide | undefined;
	readonly hides: Decide | undefined;
}) {
	const { t } = useMessages(messages);
	const open = flow.changes.filter(({ status }) => status === "open");
	const closed = flow.changes.filter(({ status }) => status !== "open");
	const titleOf = (n: number) => plain(flow.changes.find((change) => change.n === n)?.title ?? `${n}`);
	const { list, onClickCapture } = useKept();
	const shown = open.filter(needsPerson);
	const gone = useGone([
		...shown.map(({ n }) => `change ${n}`),
		...proposals(flow).map(({ name, version }) => `workflow ${version} ${name}`),
		...(flow.kept ?? []).filter(({ why }) => why === "away").map(({ path }) => `folder ${path}`),
	]);
	/** The change that says what its odd git settings can do: once is enough. */
	const explains = shown.find(
		({ needs, at, stages, commits }) =>
			needs === "approval" && stages[at!]?.commands !== undefined && commits.at(-1)!.settings.odd.length > 0,
	);
	const row = (change: ChangeView) => (
		<ChangeRow change={change} decide={decide} explains={change === explains} key={change.n} titleOf={titleOf} />
	);
	return (
		<Gone value={gone}>
			<div onClickCapture={onClickCapture} ref={list} tabIndex={-1}>
				{/* One list: a change that no longer waits for a person moves, and stays as it was opened. */}
				{[
					...shown.map(row),
					...proposals(flow).map((workflow) => (
						<Proposal
							before={flow.workflows.findLast(
								({ name, status }) => name === workflow.name && status === "accepted",
							)}
							decide={decide}
							key={`${workflow.name} ${workflow.version}`}
							workflow={workflow}
						/>
					)),
					...open.filter((change) => !needsPerson(change)).map(row),
				]}
				{closed.length === 0 ? null : (
					<details className={styles.apart}>
						<summary>{t("changesClosed", closed.length)}</summary>
						{closed.map(row)}
					</details>
				)}
				{flow.kept === undefined ? null : (
					<section className={styles.apart}>
						<strong>{t("keptTitle")}</strong>
						{flow.kept.map(({ path, why }) => (
							<KeptFolder hides={hides} key={path} path={path} why={why} />
						))}
					</section>
				)}
				<Text className={`${styles.faded} ${styles.apart}`}>{t("changesLimit")}</Text>
				<details>
					<summary>{t("limits")}</summary>
					<ul className={styles.list}>
						{(["limitPackages", "limitFiles", "limitPath", "limitPlugins"] as const).map((key) => (
							<li key={key}>{t(key)}</li>
						))}
					</ul>
				</details>
			</div>
		</Gone>
	);
}

function useWaits() {
	const { t } = useMessages(messages);
	return ({ needs, run, at, stages, commits, evidence, blockers }: ChangeView, titleOf: (n: number) => string) => {
		const sha = commits.at(-1)?.sha;
		switch (needs) {
			case undefined:
			case "approval":
				return undefined;
			case "commit":
				return t("needsCommit");
			case "fix":
				return t(
					evidence.some(({ kind, commit }) => kind === "sentBack" && commit === sha) ? "needsFixBack" : "needsFix",
				);
			case "decision":
				return t("needsDecision");
			case "changes":
				return t("needsChanges", blockers.map(titleOf).join(", "));
			case "stage": {
				if (run !== undefined) {
					if (!run.started) return t(run.heavy ? "runHeavy" : "runWaits");
					if (run.reading) return t("runReads");
					return t(run.lane ? "runLane" : "runNow");
				}
				const { by, commands } = stages[at!]!;
				if (by === "maker") return t("needsMaker", plain(commits.at(-1)!.by));
				if (by === "judge") return t("needsJudge");
				if (by === "coordinator") return t("needsCoordinator");
				return t(commands === undefined ? "needsAnswer" : "needsRun");
			}
		}
	};
}

/** What a person is asked, in one line. */
function useAsked() {
	const { t } = useMessages(messages);
	return ({ n, needs, lost = [], commits }: ChangeView, stage: Stage) => {
		if (needs === "decision") return t("askGoOn");
		const sha = short(commits.at(-1)!.sha);
		if (lost.length > 0) return t(lost.some(({ change }) => change === n) ? "askAgain" : "askAnyway");
		if (stage.commands === undefined) return t("askItems", plain(stage.name), sha);
		const { branch } = stage;
		// Only what the command itself says too.
		return branch !== undefined && onlyPush(stage) && stage.commands[0]!.trim().endsWith(` HEAD:${branch}`)
			? t("askPush", sha, branch)
			: t("askRun", plain(stage.name), sha);
	};
}

/** The full date is in the tip. */
function When({ at }: { readonly at: number }) {
	const { t } = useMessages(messages);
	return (
		<time dateTime={new Date(at).toISOString()} title={t("when", at)}>
			{t("whenShort", at)}
		</time>
	);
}

function ChangeRow({
	change,
	decide,
	explains,
	titleOf,
}: {
	readonly explains: boolean;
	readonly change: ChangeView;
	readonly decide: Decide | undefined;
	readonly titleOf: (n: number) => string;
}) {
	const { t } = useMessages(messages);
	const waits = useWaits();
	const asked = useAsked();
	const asks = decide !== undefined && needsPerson(change);
	const { n, title, at, stages, commits, status, needs, blockers, packagesChanged } = change;
	const newest = commits.at(-1);
	const stage = at === undefined ? undefined : stages[at];
	const words = [
		...(stage === undefined
			? [t(status === "done" ? "changeDone" : "changeDropped")]
			: [t("stageAt", plain(stage.name), at! + 1, stages.length)]),
		...(newest === undefined ? [] : [short(newest.sha), t("linesChanged", newest.lines)]),
		// The question says it.
		asks ? undefined : waits(change, titleOf),
	].filter((word) => word !== undefined);
	return (
		<div className={styles.change} data-swarm-change={n}>
			<details>
				<summary>
					<strong>{plain(title)}</strong>
					{asks ? <span className={styles.badge}>{t("needsYou")}</span> : null}
					{asks ? <span className={styles.asked}>{asked(change, stage!)}</span> : null}
				</summary>
				<Stages change={change} />
			</details>
			<Text className={styles.faded}>{words.join(" · ")}</Text>
			{blockers.length === 0 || needs === "changes" ? null : (
				<Text className={styles.faded}>{t("changeAfter", blockers.map(titleOf).join(", "))}</Text>
			)}
			{packagesChanged ? <Text>{t("packagesChanged")}</Text> : null}
			{status !== "open" ? null : (
				<Decision change={change} decide={decide} explains={explains} stage={stage!} titleOf={titleOf} />
			)}
		</div>
	);
}

/** What a person decides on `change` now, and what exactly that is about. */
function Decision({
	change,
	stage,
	decide,
	explains,
	titleOf,
}: {
	readonly explains: boolean;
	readonly titleOf: (n: number) => string;
	readonly change: ChangeView;
	readonly stage: Stage;
	readonly decide: Decide | undefined;
}) {
	const { t } = useMessages(messages);
	const action = useAction(decide);
	const { n, needs, folder, commits, evidence, mayHaveRun = false, lost = [], arrived, settingsChanged } = change;
	const everywhere =
		arrived !== undefined && arrived.states.length > 0 && arrived.states.every((one) => one === "there");
	const newest = commits.at(-1);
	const shown = {
		...{ change: n, stage: stage.name, commit: newest?.sha ?? "", seen: evidence.at(-1)?.n ?? 0 },
		...{ folder, pushes: newest?.pushes ?? [], commands: stage.commands ?? [] },
		settings: newest?.settings ?? { id: "", keys: [], odd: [] },
		lost: lost.map(({ run }) => run),
		...(stage.branch === undefined ? {} : { branch: stage.branch }),
	};
	/** What was on the page when Send back was pressed: the note is about that, whatever comes meanwhile. */
	const [back, setBack] = useState<typeof shown>();
	const [note, setNote] = useState("");
	const { place, tooSoon, said } = useSteady(
		`${needs} ${mayHaveRun} ${arrived?.states} ${back !== undefined} ${JSON.stringify(shown)}`,
	);

	const press = (act: () => unknown) => (event: MouseEvent<HTMLElement>) => {
		if (!tooSoon(event)) void act();
	};
	const send = (decision: Exclude<Evidence["kind"], "result">, on = shown, more: { note?: string } = {}) =>
		action.run((ctx) => decide!.decideStage({ ...on, ...more, decision }, ctx));
	const sendBack = async () => {
		const text = note.trim();
		const sent = await send("sentBack", back, text === "" ? {} : { note: text });
		if (sent.kind === "done") close();
	};
	const close = () => {
		setBack(undefined);
		setNote("");
	};
	const { stage: name, commit, seen } = shown;
	const drop = (
		<Button
			hierarchy="tertiary"
			key="drop"
			onClick={press(() =>
				action.run((ctx) =>
					decide!.dropChange({ change: n, stage: name, commit, seen, needs: needs!, lost: shown.lost }, ctx),
				),
			)}
			pending={action.pending}
		>
			{t("dropChange")}
		</Button>
	);
	const buttons = (): ReactNode => {
		if (decide === undefined) return null;
		if (back !== undefined)
			return (
				<>
					<Button key="send" onClick={press(sendBack)} pending={action.pending}>
						{t("sendBack")}
					</Button>
					<Button hierarchy="tertiary" key="cancel" onClick={press(close)}>
						{t("cancel")}
					</Button>
				</>
			);
		if (needs === "approval")
			return (
				<>
					<Button key="approve" onClick={press(() => send("approved"))} pending={action.pending}>
						{t(lost.some((one) => one.change === n) ? "approveAgain" : "approveStage", plain(stage.name))}
					</Button>
					<Button hierarchy="secondary" key="back" onClick={press(() => setBack(shown))} pending={action.pending}>
						{t("sendBack")}
					</Button>
					{everywhere ? (
						<Button
							hierarchy="secondary"
							key="arrived"
							onClick={press(() => send("arrived"))}
							pending={action.pending}
						>
							{t("letPass")}
						</Button>
					) : null}
				</>
			);
		if (needs === "decision")
			return (
				<>
					<Button key="on" onClick={press(() => send("goOn"))} pending={action.pending}>
						{t("goOn")}
					</Button>
					{drop}
				</>
			);
		return null;
	};
	return (
		<>
			{needs === "approval" && stage.commands !== undefined ? (
				<What arrived={arrived} commit={shown.commit} explains={explains} target={shown} />
			) : null}
			{needs === "approval" && stage.items !== undefined ? <Items items={stage.items} /> : null}
			{mayHaveRun ? (
				<>
					<Text>{t("lostSettle")}</Text>
					<Text className={styles.failed}>
						{t(isPush(stage) ? "mayBePushed" : "mayHaveRun", short(shown.commit))}
					</Text>
					<ul className={styles.list}>
						{lost.map((one) => (
							<li key={one.run}>
								{titleOf(one.change)}, {plain(one.stage)}, <When at={one.at} />
								<Lines lines={commandLines(one.commands)} />
							</li>
						))}
					</ul>
				</>
			) : null}
			{settingsChanged === undefined ? null : (
				<Text className={styles.failed}>{t("settingsChanged", settingsChanged.map(plain).join(", "))}</Text>
			)}
			{everywhere && !onlyPush(stage) ? <Text>{t("onlyArrived")}</Text> : null}
			{back === undefined ? null : (
				<ControlAndLabel label={t("sendBackWhy", short(back.commit))}>
					<TextArea autoFocus maxLength={2000} onValueChange={setNote} rows={3} value={note} />
				</ControlAndLabel>
			)}
			<div className={styles.actions} data-swarm-buttons="" ref={place}>
				{buttons()}
				{decide === undefined ? null : said}
			</div>
			<ErrorLine text={action.error} />
		</>
	);
}

/** Never cut: an approval holds for all of it. */
function What({
	target: { folder, pushes, commands, branch, settings },
	commit,
	arrived,
	explains,
}: {
	readonly explains: boolean;
	readonly target: Target;
	readonly commit: string;
	readonly arrived: ChangeView["arrived"];
}) {
	const { t } = useMessages(messages);
	const others = settings.keys.filter(({ key }) => !settings.odd.includes(key));
	return (
		<>
			<dl className={styles.target}>
				<dt>{t("targetFolder")}</dt>
				<dd>{plain(folder)}</dd>
				<dt>{t("targetPushes")}</dt>
				<dd>
					{pushes.map(({ address, id }, index) => (
						<div key={id}>
							{plain(address)}
							{arrived?.states[index] === undefined ? null : (
								<strong> {t("arrivedState", arrived.states[index], short(commit))}</strong>
							)}
						</div>
					))}
					{arrived === undefined ? null : (
						<div className={styles.faded}>
							{t("lookedAt")} <When at={arrived.at} />
						</div>
					)}
				</dd>
				{branch === undefined ? null : (
					<>
						<dt>{t("targetBranch")}</dt>
						<dd>{branch}</dd>
					</>
				)}
				<dt>{t("targetCommands")}</dt>
				<dd>
					<Lines lines={commandLines(commands)} />
				</dd>
				{settings.keys.length === 0 ? null : (
					<>
						<dt>{t("targetSettings")}</dt>
						<dd>
							{settings.odd.map(plain).join(", ")}
							{explains ? <div className={`${styles.faded} ${styles.small}`}>{t("settingsFiles")}</div> : null}
							{others.length === 0 ? null : (
								<details className={`${styles.faded} ${styles.small}`}>
									<summary>{t("otherSettings", others.length)}</summary>
									<div>{others.map(({ key }) => plain(key)).join(", ")}</div>
								</details>
							)}
						</dd>
					</>
				)}
			</dl>
			{branch === undefined ? <Text>{t("notChecked")}</Text> : null}
		</>
	);
}

const Items = ({ items }: { readonly items: readonly string[] }) => (
	<ul className={styles.list}>
		{items.map((item) => (
			<li key={item}>
				<Own text={plain(item)} />
			</li>
		))}
	</ul>
);

function Stages({ change: { stages, evidence, commits } }: { readonly change: ChangeView }) {
	const { t } = useMessages(messages);
	const newest = commits.at(-1)?.sha;
	const earlier = evidence.filter(({ commit }) => commit !== newest);
	return (
		<>
			<ol className={styles.list}>
				{stages.map(({ name, approval, branch, commands }) => (
					<li key={name}>
						{plain(name)}
						{evidence
							.filter(({ commit, stage }) => commit === newest && stage === name)
							.map((one) => (
								<Said key={one.n} one={one} />
							))}
						{approval &&
						commands !== undefined &&
						branch === undefined &&
						evidence.some(
							(one) => one.commit === newest && one.stage === name && one.kind === "result" && one.pass,
						) ? (
							<Text className={styles.faded}>{t("notChecked")}</Text>
						) : null}
					</li>
				))}
			</ol>
			{earlier.length === 0 ? null : (
				<details>
					<summary>{t("earlierCommits")}</summary>
					{earlier.map((one) => (
						<div key={one.n}>
							<Text>
								{short(one.commit)} · {plain(one.stage)}
							</Text>
							<Said one={one} />
						</div>
					))}
				</details>
			)}
		</>
	);
}

/** One answer, run or decision. What an agent answered is marked as its word. */
function Said({
	one: { kind, pass, by: who, at, note, answers, exitCode, output, command },
}: {
	readonly one: Evidence;
}) {
	const { t } = useMessages(messages);
	const by = plain(who);
	const words = () => {
		if (kind !== "result") return t(kind === "goOn" ? "goneOn" : kind === "arrived" ? "letPassed" : kind, by);
		if (answers !== undefined) return t(pass ? "saysPassed" : "saysFailed", by);
		if (pass) return t("ranPassed");
		return exitCode === null ? t("ranLate") : t("ranFailed", exitCode ?? 0);
	};
	return (
		<>
			<Text className={pass ? styles.passed : styles.failed}>
				{words()} <span className={styles.faded}>{t("when", at)}</span>
			</Text>
			{note === undefined ? null : <Text className={styles.text}>{note}</Text>}
			{answers === undefined ? null : (
				<ul className={styles.list}>
					{answers.map(({ item, answer, note }) => (
						<li key={item}>
							<Own
								text={`${plain(item)}: ${t(answer === "n/a" ? "answerNone" : answer === "pass" ? "answerPass" : "answerFail")}${note === undefined ? "" : ` (${plain(note)})`}`}
							/>
						</li>
					))}
				</ul>
			)}
			{/* What a pass says is only what Swarm notes on it. */}
			{pass && output ? <pre className={styles.output}>{output}</pre> : null}
			{pass || kind !== "result" || answers !== undefined ? null : (
				<>
					<Lines lines={commandLines([command ?? ""])} />
					{output ? <pre className={styles.output}>{output}</pre> : null}
				</>
			)}
		</>
	);
}

/** An agent's words, with a line down their side however they wrap, and each long gap in them as a mark. */
function Own({ text }: { readonly text: string }) {
	const { t } = useMessages(messages);
	return (
		<span className={styles.own}>
			{gapsIn(text).map((part, index) =>
				typeof part === "string" ? (
					part
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: two gaps may be alike, and none has a state
					<mark className={styles.gap} key={index}>
						{t("gap", part.gap, part.count)}
					</mark>
				),
			)}
		</span>
	);
}

/** A line that wraps goes on under its own text. Only an agent's words have a line down their side, no rule has. */
const Lines = ({
	lines,
	marked = false,
}: {
	readonly lines: readonly (Line | string)[];
	readonly marked?: boolean;
}) => (
	<pre className={styles.lines}>
		{lines.map((one, index) => {
			const { kind, text, own }: Omit<Line, "stage"> =
				typeof one === "string" ? { kind: "same", text: one, own: 2 } : one;
			const Mark = kind === "added" ? "ins" : kind === "removed" ? "del" : "span";
			const sign = marked ? { added: "+ ", removed: "− ", same: "  " }[kind] : "";
			if (own !== undefined)
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: two lines may be alike, and none has a state
					<Mark className={styles.worded} key={index}>
						<span>{sign + text.slice(0, own)}</span>
						<Own text={text.slice(own)} />
					</Mark>
				);
			const line = sign + text;
			// It goes further in, or it would look like the next line.
			const hangs = /^[+−]? */.exec(line)![0].length + 2;
			return (
				// biome-ignore lint/suspicious/noArrayIndexKey: two lines may be alike, and none has a state
				<Mark key={index} style={{ paddingInlineStart: `${hangs}ch`, textIndent: `-${hangs}ch` }}>
					{line}
				</Mark>
			);
		})}
	</pre>
);

/** A workflow an agent proposes, with every line it adds to or takes from the accepted one. */
function Proposal({
	workflow: { name, version, why, stages, proposedBy },
	before,
	decide,
}: {
	readonly workflow: Workflow;
	readonly before: Workflow | undefined;
	readonly decide: Decide | undefined;
}) {
	const { t } = useMessages(messages);
	const action = useAction(decide);
	const { place, tooSoon, said } = useSteady(`${before?.version}`);
	const words = ({ by, heavy, minutes, waits, approval, onFail, commands, branch }: Stage) => [
		t("stageBy", by),
		...(branch === undefined ? [] : [t("stageBranch", branch)]),
		...(commands === undefined ? [] : [t("stageMinutes", minutes ?? 10)]),
		...(heavy ? [t("stageHeavy")] : []),
		...(waits ? [t("stageWaits")] : []),
		...(approval ? [t("stageApproval")] : []),
		t(onFail === "fix" ? "stageFix" : "stageRetry"),
	];
	const next = linesOf(stages, words);
	const lines = compared(before === undefined ? next : linesOf(before.stages, words), next);
	const changed = before === undefined ? [] : changedOnly(lines);
	const folds = changed.length > 0 && changed.length < lines.length;
	const press = (accept: boolean) => (event: MouseEvent<HTMLElement>) => {
		if (!tooSoon(event)) void action.run((ctx) => decide!.decideWorkflow({ name, version, accept }, ctx));
	};
	return (
		<div className={styles.change} data-swarm-proposal={name}>
			<div>
				<strong>{t(before === undefined ? "proposalNew" : "proposalChange", plain(name))}</strong>
				{decide === undefined ? null : <span className={styles.badge}>{t("needsYou")}</span>}
				{decide === undefined ? null : <span className={styles.asked}>{t("askAccept")}</span>}
			</div>
			<Text className={styles.text}>{t("proposalWhy", plain(proposedBy), plain(why))}</Text>
			<Lines lines={folds ? changed : lines} marked={before !== undefined} />
			<div className={styles.actions} data-swarm-buttons="" ref={place}>
				{decide === undefined ? null : (
					<>
						<Button onClick={press(true)} pending={action.pending}>
							{t("accept")}
						</Button>
						<Button hierarchy="secondary" onClick={press(false)} pending={action.pending}>
							{t("decline")}
						</Button>
						{said}
					</>
				)}
			</div>
			<ErrorLine text={action.error} />
			{/* Below the buttons: opening it moves neither. */}
			{folds ? (
				<details>
					<summary>{t("wholeWorkflow")}</summary>
					<Lines lines={lines} marked />
				</details>
			) : null}
		</div>
	);
}
