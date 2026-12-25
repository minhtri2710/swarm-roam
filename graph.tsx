// Who posted to whom: the bees in a ring, a line per direction, thicker with more posts; the same as a list below.
import { Text } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useId } from "react";
import styles from "./board.module.css";
import type { Note } from "./contract.ts";
import { messages } from "./messages.ts";

type Line = { readonly from: string; readonly to: string; readonly count: number };

export function linesOf(notes: readonly Note[]): Line[] {
	const lines = new Map<string, Line>();
	for (const { by, to } of notes)
		for (const name of to) {
			const key = `${by} ${name}`;
			lines.set(key, { from: by, to: name, count: (lines.get(key)?.count ?? 0) + 1 });
		}
	return [...lines.values()];
}

const WIDTH = 400;
/** From a bee's middle to where its lines end. */
const ROOM = 44;
const strokeOf = (count: number) => (count >= 4 ? 5 : count >= 2 ? 3 : 1.5);

export function Graph({
	names,
	notes,
	node,
}: {
	readonly names: readonly string[];
	readonly notes: readonly Note[];
	readonly node: (name: string) => ReactNode;
}) {
	const { t } = useMessages(messages);
	const arrow = useId();
	const height = Math.max(320, names.length * 50);
	const places = new Map(
		names.map((name, index) => {
			const angle = (2 * Math.PI * index) / names.length - Math.PI / 2;
			return [name, { x: WIDTH / 2 + 145 * Math.cos(angle), y: height / 2 + (height / 2 - 45) * Math.sin(angle) }];
		}),
	);
	const lines = linesOf(notes).filter(({ from, to }) => places.has(from) && places.has(to));
	return (
		<>
			<div className={styles.graph} style={{ aspectRatio: `${WIDTH} / ${height}` }}>
				<svg aria-hidden="true" viewBox={`0 0 ${WIDTH} ${height}`}>
					<marker
						id={arrow}
						markerHeight="9"
						markerUnits="userSpaceOnUse"
						markerWidth="9"
						orient="auto"
						refX="5"
						refY="5"
						viewBox="0 0 10 10"
					>
						<path d="M0 0L10 5L0 10z" />
					</marker>
					{lines.map(({ from, to, count }) => {
						const [a, b] = [places.get(from)!, places.get(to)!];
						const length = Math.hypot(b.x - a.x, b.y - a.y);
						const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
						// Among many members two bees stand closer than their rooms, and the line would point back.
						const room = Math.min(ROOM, length / 3);
						// Bent to one side, so that the line back has its own way.
						const bend = { x: (a.x + b.x) / 2 - uy * 28, y: (a.y + b.y) / 2 + ux * 28 };
						return (
							<g key={`${from} ${to}`}>
								<path
									d={`M${a.x + ux * room} ${a.y + uy * room}Q${bend.x} ${bend.y} ${b.x - ux * room} ${b.y - uy * room}`}
									fill="none"
									markerEnd={`url(#${arrow})`}
									strokeWidth={strokeOf(count)}
								/>
								<text x={(a.x + b.x) / 2 - uy * 14} y={(a.y + b.y) / 2 + ux * 14}>
									{count}
								</text>
							</g>
						);
					})}
				</svg>
				{names.map((name) => {
					const { x, y } = places.get(name)!;
					return (
						<div
							className={styles.node}
							key={name}
							style={{ insetInlineStart: `${(100 * x) / WIDTH}%`, insetBlockStart: `${(100 * y) / height}%` }}
						>
							{node(name)}
						</div>
					);
				})}
			</div>
			{lines.length === 0 ? <Text className={styles.faded}>{t("noLines")}</Text> : null}
			<ul className={styles.list}>
				{lines.map(({ from, to, count }) => (
					<li key={`${from} ${to}`}>{t("posts", from, to, count)}</li>
				))}
			</ul>
		</>
	);
}
