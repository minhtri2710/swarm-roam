// The card of a plan that waits: Pi draws the request around it, in the conversation and in the Inbox. It holds the
// live swarm and offers Approve only for the very plan it was raised for; the swarm's own approve decides.
import { Button, Text } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	navigate,
	type RequestFormProps,
	useAction,
	useLinks,
	useMessages,
	usePageSlot,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./board.module.css";
import { BoardTab, Fold } from "./board.tsx";
import { CARD_ANSWERS, type PlanCard, SwarmKind, type WaitCard } from "./contract.ts";
import { messages } from "./messages.ts";

type Props = RequestFormProps<Static<typeof PlanCard.input>, Static<typeof PlanCard.answer>>;
const READ = ["swarm"] as const;

export function PlanWords() {
	const { t } = useMessages(messages);
	return <>{t("cardPlanned")}</>;
}

export function PlanCardForm(form: Props) {
	const { t } = useMessages(messages);
	const { status, mine } = form;
	if (status === "open" && (form.canAnswer || form.refreshing)) return <Waiting {...form} />;
	return status === "declined" || mine?.text === CARD_ANSWERS.notNow ? (
		<Text className={styles.faded}>{t("cardClosed")}</Text>
	) : null;
}

type WaitInput = Static<typeof WaitCard.input>;

export function WaitWords({ input }: { readonly input: WaitInput }) {
	const { t } = useMessages(messages);
	return <>{t("waitFor", input.waits)}</>;
}

/** Leads to the board's tab of changes, where the person sees what it is and decides. */
export function WaitCardForm({
	input: { swarm },
	workspace,
	status,
}: RequestFormProps<WaitInput, Static<typeof WaitCard.answer>>) {
	const { t } = useMessages(messages);
	const hold = useThing(SwarmKind, workspace, status === "open" ? swarm : undefined, []);
	const [, pick] = usePageSlot(BoardTab, swarm);
	const side = useSessionSide();
	const links = useLinks();
	if (status === "declined") return <Text className={styles.faded}>{t("waitClosed")}</Text>;
	if (status !== "open") return null;
	// Removed while the session's worker was away, which closes the card once it runs again.
	if (hold.kind === "unavailable") return <Text>{t("cardGone")}</Text>;
	const open = () => {
		pick("changes");
		if (side === undefined) navigate(links.href({ kind: "thing", workspace, thing: swarm }));
		else side.open(swarm);
	};
	return (
		<div className={styles.card} data-swarm-wait="">
			<div className={styles.actions}>
				<Button onClick={open}>{t("cardOpen")}</Button>
			</div>
		</div>
	);
}

/** A second press of a double one may still come this long after what the card offers changed: it was meant for before. */
const CALM_MS = 800;

/** Whether a press comes too soon after `offer` changed on the page, or first showed. */
function useTooSoon(offer: string) {
	const changed = useRef(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the time of each change of the offer
	useLayoutEffect(() => {
		changed.current = performance.now();
	}, [offer]);
	return (event: { readonly timeStamp: number }) => event.timeStamp - changed.current < CALM_MS;
}

/** How often the card notes where its buttons are, and how many notes a press looks back: about the time a person takes to aim. */
const NOTE_MS = 100;
const NOTES = 4;
/** For Not now, which closes the card for good: a tap for Approve may come later than that after the card moved up. */
const CLOSE_NOTES = 10;
/** While the card keeps moving, how long after the first move Not now looks back that far; then only as far as the others. */
const CLOSE_MS = 2000;
/** Moves less than this apart are one run. Longer than `CLOSE_NOTES` look back: moves further apart leave time between. */
const RUN_MS = 1500;

/** How near to a press that was not taken another one is its second. */
const NEAR_PX = 16;

/**
 * Whether a press of the pointer was meant for another button of the card: one was pressed less than `CALM_MS` before (a
 * double press, and the board opened beside the chat moved the buttons), or one was just now where the press lands. It
 * looks back no longer than that: an answer being written below moves the card up line by line. The second press of one
 * not taken is not taken either. Not now looks back longer, but in a card that goes on moving only for `CLOSE_MS`, so
 * that it stays in reach while a long answer is written. After a move sideways, as by the divider beside the chat, none is
 * taken for `CALM_MS`.
 */
function useSlid() {
	const buttons = useRef<HTMLDivElement>(null);
	const places = useRef<(readonly [Element, DOMRect])[][]>([]);
	const last = useRef<{ readonly button: Element; readonly at: number }>(undefined);
	const refused = useRef<{ readonly x: number; readonly y: number; readonly at: number }>(undefined);
	const lefts = useRef<ReadonlyMap<Element, number>>(new Map());
	const moved = useRef(Number.NEGATIVE_INFINITY);
	/** The run of moves up or down: when its first and its last were. */
	const run = useRef({ top: Number.NaN, first: Number.NEGATIVE_INFINITY, last: Number.NEGATIVE_INFINITY });
	useEffect(() => {
		const note = () => {
			const row = buttons.current;
			const all = [...(row?.children ?? [])] as HTMLElement[];
			places.current = [
				...places.current.slice(1 - CLOSE_NOTES),
				all.map((one) => [one, one.getBoundingClientRect()] as const),
			];
			// From the layout: a press changes a button's size for a moment, which is no move.
			const edge = row === null ? 0 : row.getBoundingClientRect().left - row.offsetLeft;
			const now = new Map(all.map((one) => [one, edge + one.offsetLeft]));
			if (all.some((one) => Math.abs(now.get(one)! - (lefts.current.get(one) ?? now.get(one)!)) >= 1))
				moved.current = performance.now();
			lefts.current = now;
			const top = row?.getBoundingClientRect().top ?? Number.NaN;
			if (Math.abs(top - run.current.top) >= 1) {
				const at = performance.now();
				if (at - run.current.last >= RUN_MS) run.current.first = at;
				run.current.last = at;
			}
			run.current.top = top;
		};
		note();
		const timer = setInterval(note, NOTE_MS);
		return () => clearInterval(timer);
	}, []);
	const slid = (event: MouseEvent<HTMLElement>, notes: number) => {
		const { detail, clientX: x, clientY: y, currentTarget: button, timeStamp: at } = event;
		// The keyboard's press has no place, and its focus stays on the button.
		if (detail === 0) return false;
		const before = last.current;
		if (before !== undefined && before.button !== button && at - before.at < CALM_MS) return true;
		if (at - moved.current < CALM_MS) return true;
		const not = refused.current;
		if (not !== undefined && at - not.at < CALM_MS && Math.hypot(x - not.x, y - not.y) < NEAR_PX) return true;
		const { first, last: latest } = run.current;
		const isOver = at - latest < RUN_MS && at - first >= CLOSE_MS;
		const looked = places.current.slice(-(isOver ? NOTES : notes));
		const other = looked.some((then) =>
			then.some(
				([one, { left, right, top, bottom }]) =>
					one !== button && x >= left && x <= right && y >= top && y <= bottom,
			),
		);
		if (other) refused.current = { x, y, at };
		else last.current = { button, at };
		return other;
	};
	return { buttons, slid };
}

function Waiting({ input, workspace, canAnswer, pending, failed, answer }: Props) {
	const { t } = useMessages(messages);
	const hold = useThing(SwarmKind, workspace, input.swarm, READ);
	const action = useAction();
	const side = useSessionSide();
	const links = useLinks();
	/** From the press until the card closes: it stays as it was, so that nothing else comes under a second press. */
	const [approving, setApproving] = useState(false);
	const swarm = hold.kind === "ready" ? hold.held.data.swarm : undefined;
	const decide = hold.kind === "ready" ? hold.held.can.decide : undefined;
	const waits = swarm !== undefined && !swarm.approved && swarm.finished === undefined;
	const same = approving || (waits && swarm.revision === input.revision);
	/** Folding the goal moves the buttons. */
	const [folds, setFolds] = useState(0);
	const tooSoon = useTooSoon(`${hold.kind} ${waits} ${same} ${folds}`);
	const { buttons, slid } = useSlid();
	if (hold.kind === "loading") return null;
	const press =
		(act: () => unknown, notes = NOTES) =>
		(event: MouseEvent<HTMLElement>) => {
			if (!approving && !tooSoon(event) && !slid(event, notes)) act();
		};
	const approve = async () => {
		setApproving(true);
		const done = await action.run((ctx) => decide!.approve({ revision: input.revision }, ctx));
		if (done.kind !== "done") return setApproving(false);
		await new Promise((resolve) => setTimeout(resolve, CALM_MS));
		// Closes the card. When that fails the worker closes it.
		await answer({ text: CARD_ANSWERS.approved });
		setApproving(false);
	};
	const open = () =>
		side === undefined
			? navigate(links.href({ kind: "thing", workspace, thing: input.swarm }))
			: side.open(input.swarm);
	return (
		<div className={styles.card} data-swarm-card="">
			{swarm === undefined ? (
				<Text>{t("cardGone")}</Text>
			) : same ? (
				<>
					<Fold onFold={() => setFolds(folds + 1)} text={swarm.goal} />
					<Text className={styles.faded}>{t("cardBriefs")}</Text>
					{/* biome-ignore lint/a11y/useSemanticElements: without its dots Safari reads it as no list */}
					{/* biome-ignore lint/a11y/noRedundantRoles: the same */}
					<ul className={styles.list} role="list">
						{swarm.members.map(({ name, brief, verifier, worktree, model, level }) => (
							<li key={name}>
								<details>
									<summary>
										<strong>@{name}</strong>{" "}
										<span className={styles.faded}>
											{[
												...(verifier ? [t("verifier")] : []),
												t(worktree ? "ownBranch" : "sharedFolder"),
												...(model !== undefined
													? [model.model]
													: level !== undefined
														? [t("level", level)]
														: []),
											].join(" · ")}
										</span>
									</summary>
									<Text className={styles.text}>{brief}</Text>
								</details>
							</li>
						))}
					</ul>
				</>
			) : (
				<Text>{t(swarm.finished !== undefined ? "finished" : waits ? "cardChanged" : "running")}</Text>
			)}
			<div className={styles.actions} ref={buttons}>
				{/* Approve is first: a card that an answer below moves up never brings it to where another button was. */}
				{same && decide !== undefined ? (
					<Button disabled={pending || !canAnswer} onClick={press(approve)} pending={approving}>
						{t("approve")}
					</Button>
				) : null}
				{swarm === undefined ? null : (
					<Button hierarchy="secondary" onClick={press(open)}>
						{t("cardOpen")}
					</Button>
				)}
				{swarm === undefined || waits || approving ? (
					<Button
						disabled={pending || !canAnswer}
						hierarchy="tertiary"
						onClick={press(() => answer({ text: CARD_ANSWERS.notNow }), CLOSE_NOTES)}
					>
						{t("cardNotNow")}
					</Button>
				) : null}
			</div>
			<ErrorLine text={action.error} />
			{failed ? <ErrorLine text={t("cardFailed")} /> : null}
		</div>
	);
}
