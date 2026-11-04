/**
 * Line comments on a diff (Rogue Agent wave 2, R2). A comment is pinned to a
 * line of the new text, or of the old text for a removed line. Comments are
 * collected and sent to the agent as one batch message.
 */

export type DiffRow = {
	kind: "add" | "del" | "ctx";
	oldNo: number | null;
	newNo: number | null;
	text: string;
};

export type LineComment = {
	id: string;
	path: string;
	side: "old" | "new";
	line: number;
	lineText: string;
	text: string;
};

// Above this many cells the line-by-line table is not worth building.
const MAX_CELLS = 4_000_000;

function split(text: string | null | undefined): string[] {
	if (!text) return [];
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (lines[lines.length - 1] === "") lines.pop();
	return lines;
}

/** Line diff by longest common subsequence, trimmed of the shared head and tail. */
export function diffRows(
	before: string | null | undefined,
	after: string | null | undefined,
): DiffRow[] {
	const a = split(before);
	const b = split(after);
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (
		tail < a.length - head &&
		tail < b.length - head &&
		a[a.length - 1 - tail] === b[b.length - 1 - tail]
	) {
		tail++;
	}
	const midA = a.slice(head, a.length - tail);
	const midB = b.slice(head, b.length - tail);
	const rows: DiffRow[] = [];
	for (let i = 0; i < head; i++) {
		rows.push({ kind: "ctx", oldNo: i + 1, newNo: i + 1, text: a[i] });
	}

	if (midA.length * midB.length > MAX_CELLS) {
		midA.forEach((t, i) =>
			rows.push({ kind: "del", oldNo: head + i + 1, newNo: null, text: t }),
		);
		midB.forEach((t, i) =>
			rows.push({ kind: "add", oldNo: null, newNo: head + i + 1, text: t }),
		);
	} else {
		const n = midA.length;
		const m = midB.length;
		const table: number[][] = Array.from({ length: n + 1 }, () =>
			new Array<number>(m + 1).fill(0),
		);
		for (let i = n - 1; i >= 0; i--) {
			for (let j = m - 1; j >= 0; j--) {
				table[i][j] =
					midA[i] === midB[j]
						? table[i + 1][j + 1] + 1
						: Math.max(table[i + 1][j], table[i][j + 1]);
			}
		}
		let i = 0;
		let j = 0;
		while (i < n || j < m) {
			if (i < n && j < m && midA[i] === midB[j]) {
				rows.push({
					kind: "ctx",
					oldNo: head + i + 1,
					newNo: head + j + 1,
					text: midA[i],
				});
				i++;
				j++;
			} else if (j < m && (i >= n || table[i][j + 1] > table[i + 1][j])) {
				rows.push({
					kind: "add",
					oldNo: null,
					newNo: head + j + 1,
					text: midB[j],
				});
				j++;
			} else {
				rows.push({
					kind: "del",
					oldNo: head + i + 1,
					newNo: null,
					text: midA[i],
				});
				i++;
			}
		}
	}
	for (let k = 0; k < tail; k++) {
		const ai = a.length - tail + k;
		const bi = b.length - tail + k;
		rows.push({ kind: "ctx", oldNo: ai + 1, newNo: bi + 1, text: a[ai] });
	}
	return rows;
}

/** The line number a comment on this row points at, and which text it is in. */
export function commentAnchor(row: DiffRow): {
	side: "old" | "new";
	line: number;
} {
	return row.kind === "del"
		? { side: "old", line: row.oldNo as number }
		: { side: "new", line: row.newNo as number };
}

/** One message for the agent covering every comment, grouped by file. */
export function formatCommentBatch(comments: readonly LineComment[]): string {
	const real = comments.filter((c) => c.text.trim().length > 0);
	if (real.length === 0) return "";
	const byFile = new Map<string, LineComment[]>();
	for (const c of real) {
		const list = byFile.get(c.path) ?? [];
		list.push(c);
		byFile.set(c.path, list);
	}
	const out: string[] = [
		`I reviewed your changes and have ${real.length} ${real.length === 1 ? "comment" : "comments"}. Please address each one, then tell me what you changed.`,
	];
	for (const [path, list] of byFile) {
		out.push("", path);
		for (const c of [...list].sort((x, y) => x.line - y.line)) {
			const where =
				c.side === "old" ? `line ${c.line} (removed line)` : `line ${c.line}`;
			const quoted =
				c.lineText.length > 160 ? `${c.lineText.slice(0, 160)}...` : c.lineText;
			out.push(
				`- ${where}: \`${quoted.trim()}\``,
				`  ${c.text.trim().replace(/\n/g, "\n  ")}`,
			);
		}
	}
	return out.join("\n");
}
