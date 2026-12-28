// What the board shows of a change, as dropping it names it.
import type { ChangeView } from "../contract.ts";

export const seenOf = ({ changes }: { readonly changes: readonly ChangeView[] }, change: number) => {
	const { at = 0, stages, needs, commits, evidence, lost = [] } = changes.find(({ n }) => n === change)!;
	return {
		...{ change, stage: stages[at]!.name, needs: needs!, commit: commits.at(-1)?.sha ?? "" },
		...{ seen: evidence.at(-1)?.n ?? 0, lost: lost.map(({ run }) => run) },
	};
};
