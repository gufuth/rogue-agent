"use client";

import { MessageSquarePlus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	commentAnchor,
	type DiffRow,
	diffRows,
	type LineComment,
} from "@/lib/diff-comments";

type CommentableDiffProps = {
	/** Path used to label each comment. */
	path: string;
	before: string | null | undefined;
	after: string | null | undefined;
	comments: readonly LineComment[];
	onAdd: (comment: Omit<LineComment, "id">) => void;
	onRemove: (id: string) => void;
};

const ROW_TINT: Record<DiffRow["kind"], string> = {
	add: "bg-blue-500/10",
	del: "bg-orange-500/10",
	ctx: "",
};
const MARK: Record<DiffRow["kind"], string> = { add: "+", del: "-", ctx: " " };

/**
 * A plain line diff where any line can take a comment. Comments are only
 * collected here; the panel sends them to the agent as one batch.
 */
export function CommentableDiff({
	path,
	before,
	after,
	comments,
	onAdd,
	onRemove,
}: CommentableDiffProps) {
	const rows = useMemo(() => diffRows(before, after), [before, after]);
	const [draftAt, setDraftAt] = useState<number | null>(null);
	const [draft, setDraft] = useState("");

	const commentsFor = (row: DiffRow) => {
		const anchor = commentAnchor(row);
		return comments.filter(
			(c) => c.side === anchor.side && c.line === anchor.line,
		);
	};

	const submit = (row: DiffRow) => {
		const text = draft.trim();
		if (!text) return;
		const anchor = commentAnchor(row);
		onAdd({ path, side: anchor.side, line: anchor.line, lineText: row.text, text });
		setDraft("");
		setDraftAt(null);
	};

	return (
		<div
			className="overflow-x-auto rounded-md border border-border font-mono text-xs"
			data-testid="commentable-diff"
		>
			{rows.map((row, index) => {
				const existing = commentsFor(row);
				const anchor = commentAnchor(row);
				return (
					<div key={`${row.oldNo ?? "n"}-${row.newNo ?? "n"}-${index}`}>
						<div
							className={`group flex items-start gap-1 px-1 ${ROW_TINT[row.kind]}`}
							data-row-kind={row.kind}
						>
							<button
								aria-label={`Comment on line ${anchor.line}`}
								className="mt-0.5 h-4 w-4 shrink-0 rounded text-muted-foreground opacity-40 hover:bg-secondary hover:opacity-100 group-hover:opacity-100"
								onClick={() => {
									setDraftAt(index);
									setDraft("");
								}}
								type="button"
							>
								<MessageSquarePlus className="h-3.5 w-3.5" />
							</button>
							<span className="w-8 shrink-0 select-none text-right text-muted-foreground">
								{anchor.line}
							</span>
							<span className="w-3 shrink-0 select-none">{MARK[row.kind]}</span>
							<span className="whitespace-pre-wrap break-all">{row.text}</span>
						</div>
						{existing.map((c) => (
							<div
								className="ml-10 flex items-start gap-2 border-l-2 border-blue-500 bg-secondary/60 px-2 py-1 font-sans"
								data-testid="line-comment"
								key={c.id}
							>
								<span className="min-w-0 flex-1 whitespace-pre-wrap">{c.text}</span>
								<button
									aria-label="Remove comment"
									className="shrink-0 text-muted-foreground hover:text-foreground"
									onClick={() => onRemove(c.id)}
									type="button"
								>
									<X className="h-3.5 w-3.5" />
								</button>
							</div>
						))}
						{draftAt === index && (
							<div className="ml-10 flex flex-col gap-1 border-l-2 border-orange-500 bg-muted/40 px-2 py-1 font-sans">
								<textarea
									aria-label={`Comment for line ${anchor.line}`}
									autoFocus
									className="w-full rounded border border-border bg-background p-1 text-xs"
									onChange={(e) => setDraft(e.target.value)}
									placeholder="What should change here?"
									rows={2}
									value={draft}
								/>
								<div className="flex gap-2">
									<Button
										disabled={draft.trim().length === 0}
										onClick={() => submit(row)}
										size="sm"
										type="button"
									>
										Add comment
									</Button>
									<Button
										onClick={() => setDraftAt(null)}
										size="sm"
										type="button"
										variant="ghost"
									>
										Cancel
									</Button>
								</div>
							</div>
						)}
					</div>
				);
			})}
		</div>
	);
}
