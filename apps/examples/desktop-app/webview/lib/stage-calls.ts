import { UNKNOWN_STEP_LABEL } from "@/lib/step-status";

/** One row under an open stage: a plain phrase, how many times in a row, and its state. */
export type StageCallRow = {
	id: string;
	label: string;
	count: number;
	done: boolean;
	failed: boolean;
};

type CallInput = { id: string; label: string; done: boolean; failed: boolean };

/**
 * Wave 8, item 3: the list of steps under a stage never repeats a placeholder.
 * A step with a real plain phrase keeps it, and the same phrase twice in a row
 * becomes one row with a count. A step that only has the placeholder
 * ("Working on it") is not listed by name; it is counted ("5 more steps"), and
 * the first of them is kept so the line can still jump to the chat.
 */
export function foldStageCalls(calls: readonly CallInput[]): {
	rows: StageCallRow[];
	unnamed: number;
	unnamedFirstId: string | null;
} {
	const rows: StageCallRow[] = [];
	let unnamed = 0;
	let unnamedFirstId: string | null = null;
	for (const call of calls) {
		const label = call.label.trim();
		if (!label || label === UNKNOWN_STEP_LABEL) {
			unnamed += 1;
			unnamedFirstId ??= call.id;
			continue;
		}
		const prev = rows[rows.length - 1];
		if (prev && prev.label === label && prev.failed === call.failed) {
			prev.count += 1;
			prev.done = prev.done && call.done;
			continue;
		}
		rows.push({ id: call.id, label, count: 1, done: call.done, failed: call.failed });
	}
	return { rows, unnamed, unnamedFirstId };
}

export function unnamedStepsText(unnamed: number, hasNamed: boolean): string {
	const more = hasNamed ? "more " : "";
	return `${unnamed} ${more}${unnamed === 1 ? "step" : "steps"}`;
}
