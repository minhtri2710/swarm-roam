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
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./board.module.css";
import { CARD_ANSWERS, type PlanCard, SwarmKind } from "./contract.ts";
import { messages } from "./messages.ts";

type Props = RequestFormProps<Static<typeof PlanCard.input>, Static<typeof PlanCard.answer>>;
const READ = ["swarm"] as const;

export function PlanCardForm(form: Props) {
	const { t } = useMessages(messages);
	const { status, mine } = form;
	if (status === "open" && (form.canAnswer || form.refreshing)) return <Waiting {...form} />;
	return status === "declined" || mine?.text === CARD_ANSWERS.notNow ? (
		<Text className={styles.faded}>{t("cardClosed")}</Text>
	) : null;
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

/** How often the card notes where its buttons are, and how far from one a press may still have been meant for it. */
const NOTE_MS = 100;
const NEAR_PX = 16;

/**
 * Whether another button was where a press of the pointer lands, up to `CALM_MS` before: the page moved (the board
 * opened beside the chat, the window changed its size), and the press was meant for that one.
 */
function useSlid() {
	const buttons = useRef<HTMLDivElement>(null);
	const places = useRef<(readonly [Element, DOMRect])[][]>([]);
	useEffect(() => {
		const note = () => {
			const now = [...(buttons.current?.children ?? [])].map((one) => [one, one.getBoundingClientRect()] as const);
			places.current = [...places.current.slice(-CALM_MS / NOTE_MS), now];
		};
		note();
		const timer = setInterval(note, NOTE_MS);
		return () => clearInterval(timer);
	}, []);
	const slid = ({ detail, clientX: x, clientY: y, currentTarget }: MouseEvent<HTMLElement>) => {
		const within = (at: DOMRect, by: number) =>
			x >= at.left - by && x <= at.right + by && y >= at.top - by && y <= at.bottom + by;
		// The keyboard's press has no place, and its focus stays on the button.
		if (detail === 0) return false;
		return places.current.some(
			(then) =>
				!then.some(([one, at]) => one === currentTarget && within(at, 0)) &&
				then.some(([one, at]) => one !== currentTarget && within(at, NEAR_PX)),
		);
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
	const tooSoon = useTooSoon(`${hold.kind} ${waits} ${same}`);
	const { buttons, slid } = useSlid();
	if (hold.kind === "loading") return null;
	const press = (act: () => unknown) => (event: MouseEvent<HTMLElement>) => {
		if (!approving && !tooSoon(event) && !slid(event)) act();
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
				{swarm === undefined ? null : (
					<Button hierarchy="secondary" onClick={press(open)}>
						{t("cardOpen")}
					</Button>
				)}
				{swarm === undefined || waits || approving ? (
					<Button
						disabled={pending || !canAnswer}
						hierarchy="tertiary"
						onClick={press(() => answer({ text: CARD_ANSWERS.notNow }))}
					>
						{t("cardNotNow")}
					</Button>
				) : null}
				{same && decide !== undefined ? (
					<Button disabled={pending || !canAnswer} onClick={press(approve)} pending={approving}>
						{t("approve")}
					</Button>
				) : null}
			</div>
			<ErrorLine text={action.error} />
			{failed ? <ErrorLine text={t("cardFailed")} /> : null}
		</div>
	);
}
