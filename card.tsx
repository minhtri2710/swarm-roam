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

function Waiting({ input, workspace, canAnswer, pending, failed, answer }: Props) {
	const { t } = useMessages(messages);
	const hold = useThing(SwarmKind, workspace, input.swarm, READ);
	const action = useAction();
	const side = useSessionSide();
	const links = useLinks();
	if (hold.kind === "loading") return null;
	const swarm = hold.kind === "ready" ? hold.held.data.swarm : undefined;
	const decide = hold.kind === "ready" ? hold.held.can.decide : undefined;
	const waits = swarm !== undefined && !swarm.approved && swarm.finished === undefined;
	const same = waits && swarm.revision === input.revision;
	const busy = action.pending || pending || !canAnswer;
	const approve = async () => {
		const done = await action.run((ctx) => decide!.approve({ revision: input.revision }, ctx));
		// Closes the card. When that fails the worker closes it.
		if (done.kind === "done") await answer({ text: CARD_ANSWERS.approved });
	};
	const open = () =>
		side === undefined
			? navigate(links.href({ kind: "thing", workspace, thing: input.swarm }))
			: side.open(input.swarm);
	return (
		<div data-swarm-card="">
			{swarm === undefined ? (
				<Text>{t("cardGone")}</Text>
			) : same ? (
				<ul className={styles.list}>
					{swarm.members.map(({ name, brief, verifier, worktree }) => (
						<li key={name}>
							<details>
								<summary>
									<strong>@{name}</strong>{" "}
									<span className={styles.faded}>
										{verifier ? t("verifier") : t(worktree ? "ownBranch" : "sharedFolder")}
									</span>
								</summary>
								<Text className={styles.text}>{brief}</Text>
							</details>
						</li>
					))}
				</ul>
			) : (
				<Text>{t(swarm.finished !== undefined ? "finished" : waits ? "cardChanged" : "running")}</Text>
			)}
			<div className={styles.actions}>
				{swarm === undefined ? null : (
					<Button hierarchy="secondary" onClick={open}>
						{t("cardOpen")}
					</Button>
				)}
				{swarm === undefined || waits ? (
					<Button disabled={busy} hierarchy="tertiary" onClick={() => void answer({ text: CARD_ANSWERS.notNow })}>
						{t("cardNotNow")}
					</Button>
				) : null}
				{same && decide !== undefined ? (
					<Button disabled={busy} onClick={() => void approve()}>
						{t("approve")}
					</Button>
				) : null}
			</div>
			<ErrorLine text={action.error} />
			{failed ? <ErrorLine text={t("cardFailed")} /> : null}
		</div>
	);
}
