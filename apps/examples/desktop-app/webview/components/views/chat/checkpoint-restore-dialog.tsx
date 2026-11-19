"use client";

import { ToolFileDiff } from "@cline/ui/components/agent-chat/tool-diff";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
	type CheckpointCompare,
	type CheckpointDialogMode,
	type CheckpointRestoreMode,
	compareStatusLabel,
	RESTORE_MODE_LABELS,
	SUMMARIZE_LABEL,
	type RestoreJournalEntry,
} from "@/lib/checkpoint-restore";
import { onRadioKeyDown, radioTabIndex } from "@/lib/radio-keys";
import { cn } from "@/lib/utils";

const MODES: CheckpointDialogMode[] = ["both", "files", "chat", "summarize"];

/** After this long on "Checking files..." the dialog says the project is large. */
const SLOW_CHECK_MS = 5000;

export type CheckpointRestoreDialogProps = {
	/** Run number of the checkpoint; null closes the dialog. */
	runCount: number | null;
	/** Chat messages a chat restore removes (this prompt and later). */
	laterMessageCount: number;
	onCancel: () => void;
	onConfirm: (mode: CheckpointDialogMode) => void;
	onCompare?: (runCount: number) => Promise<CheckpointCompare>;
	onReadJournal?: () => Promise<RestoreJournalEntry | null>;
	onUndoRestore?: (restoreId: string) => Promise<void>;
};

/**
 * One dialog for a whole-conversation checkpoint: pick what comes back
 * (files, chat or both), see exactly which files would change, restore in one
 * click. Every files restore saves a copy of the files first, so the newest
 * one can be undone from here too, even after a crash mid-restore.
 */
export function CheckpointRestoreDialog({
	runCount,
	laterMessageCount,
	onCancel,
	onConfirm,
	onCompare,
	onReadJournal,
	onUndoRestore,
}: CheckpointRestoreDialogProps) {
	const open = runCount !== null;
	const [mode, setMode] = useState<CheckpointDialogMode>("both");
	const [compare, setCompare] = useState<CheckpointCompare | null>(null);
	const [compareError, setCompareError] = useState<string | null>(null);
	const [expanded, setExpanded] = useState<string | null>(null);
	const [journal, setJournal] = useState<RestoreJournalEntry | null>(null);
	const [undoState, setUndoState] = useState<
		"idle" | "working" | "done" | string
	>("idle");

	// Bumped by "Try again" to run the comparison once more.
	const [compareAttempt, setCompareAttempt] = useState(0);

	useEffect(() => {
		if (runCount === null) return;
		setMode("both");
		setExpanded(null);
		setUndoState("idle");
		setCompareAttempt(0);
	}, [runCount]);

	// Wave 28: a big project can take a while; after 5 seconds say so, so the
	// dialog does not look hung.
	const [slowCheck, setSlowCheck] = useState(false);

	useEffect(() => {
		if (runCount === null) return;
		setCompare(null);
		setCompareError(null);
		setSlowCheck(false);
		let cancelled = false;
		const slowTimer = setTimeout(() => {
			if (!cancelled) setSlowCheck(true);
		}, SLOW_CHECK_MS);
		if (onCompare) {
			onCompare(runCount)
				.then((result) => {
					if (!cancelled) setCompare(result);
				})
				.catch(() => {
					// Plain words only: the raw error text means nothing to the person.
					if (!cancelled)
						setCompareError(
							"We could not check which files would change, so Revert is switched off for now. This can happen on a very large project with many files. Try again; if it keeps failing, restore the chat only.",
						);
				});
		}
		return () => {
			cancelled = true;
			clearTimeout(slowTimer);
		};
	}, [runCount, onCompare, compareAttempt]);

	useEffect(() => {
		if (runCount === null) return;
		let cancelled = false;
		if (onReadJournal) {
			onReadJournal()
				.then((entry) => {
					if (!cancelled) setJournal(entry);
				})
				.catch(() => {
					if (!cancelled) setJournal(null);
				});
		}
		return () => {
			cancelled = true;
		};
	}, [runCount, onReadJournal]);

	const touchesFiles = mode === "both" || mode === "files";
	const touchesChat = mode !== "files";
	const unfinished = journal?.state === "started";
	// Wave 9: a restore that changes files only runs after the person has seen
	// the comparison, and never while an undo is still running.
	// A host that offers no comparison at all (the app always does) keeps the
	// old behaviour; a comparison that is running or failed blocks Revert.
	const compareReady = !onCompare || (Boolean(compare) && !compareError);
	const revertBlocked =
		(touchesFiles && !compareReady) || undoState === "working";

	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onCancel();
			}}
		>
			<AlertDialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
				<AlertDialogHeader>
					<AlertDialogTitle>Go back to this point?</AlertDialogTitle>
					<AlertDialogDescription>
						Choose what goes back to how it was at this point. Your files are
						saved first, so a files restore can be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>

				<div
					aria-label="What to restore"
					className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
					role="radiogroup"
				>
					{MODES.map((item, index) => (
						<button
							aria-checked={mode === item}
							onKeyDown={(event) =>
								onRadioKeyDown(event, index, MODES.length, (at) =>
									setMode(MODES[at]),
								)
							}
							tabIndex={radioTabIndex(index, MODES.indexOf(mode))}
							className={cn(
								"rounded-md border px-3 py-2 text-left text-sm transition-colors",
								mode === item
									? "border-primary bg-primary/10"
									: "border-border hover:bg-muted/60",
							)}
							key={item}
							onClick={() => setMode(item)}
							role="radio"
							type="button"
						>
							<span className="block font-medium">
								{(item === "summarize" ? SUMMARIZE_LABEL : RESTORE_MODE_LABELS[item]).title}
							</span>
							<span className="block text-muted-foreground text-xs">
								{(item === "summarize" ? SUMMARIZE_LABEL : RESTORE_MODE_LABELS[item]).detail}
							</span>
						</button>
					))}
				</div>

				<section aria-label="Compare" className="space-y-2 text-sm">
					<h3 className="font-medium">Compare</h3>
					{touchesChat ? (
						<p className="text-muted-foreground" data-testid="compare-chat">
							{laterMessageCount === 0
								? "No messages leave this chat."
								: `${laterMessageCount} ${laterMessageCount === 1 ? "message" : "messages"} from this point on ${laterMessageCount === 1 ? "leaves" : "leave"} this chat. The old chat stays in your history.`}
						</p>
					) : null}
					{touchesFiles ? (
						compareError ? (
							<div className="flex items-center gap-2 text-destructive">
							<p className="flex-1">{compareError}</p>
							<button
								className="rounded-md border px-2 py-1 text-foreground hover:bg-muted/60"
								onClick={() => setCompareAttempt((n) => n + 1)}
								type="button"
							>
								Try again
							</button>
						</div>
						) : !onCompare ? (
							<p className="text-muted-foreground">
								Files cannot be checked here, so no list of changes is shown.
							</p>
						) : !compare ? (
							<p className="text-muted-foreground" data-testid="compare-checking">
								{slowCheck
									? "Still checking. This is a large project, so it takes a little longer."
									: "Checking files..."}
							</p>
						) : compare.files.length === 0 ? (
							<p className="text-muted-foreground" data-testid="compare-files">
								No files change. They already match this point.
							</p>
						) : (
							<div className="space-y-1" data-testid="compare-files">
								<p className="text-muted-foreground">
									{compare.total === 1
										? "1 file goes back to how it was."
										: `${compare.total} files go back to how they were.`}
									{compare.total > compare.files.length
										? ` Showing the first ${compare.files.length}.`
										: ""}
								</p>
								<ul className="divide-y rounded-md border">
									{compare.files.map((file) => {
										const isOpen = expanded === file.path;
										return (
											<li key={file.path}>
												<button
													aria-expanded={isOpen}
													className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-muted/60"
													onClick={() => setExpanded(isOpen ? null : file.path)}
													type="button"
												>
													{isOpen ? (
														<ChevronDown className="size-3.5 shrink-0" />
													) : (
														<ChevronRight className="size-3.5 shrink-0" />
													)}
													<span className="truncate font-mono text-xs">
														{file.path}
													</span>
													<span className="ml-auto shrink-0 text-muted-foreground text-xs">
														{compareStatusLabel(file.status)}
													</span>
													<span className="shrink-0 font-mono text-xs">
														<span className="text-emerald-600">
															+{file.additions}
														</span>{" "}
														<span className="text-red-600">-{file.deletions}</span>
													</span>
												</button>
												{isOpen ? (
													<div className="px-2 pb-2">
														<p className="pb-1 text-muted-foreground text-xs">
															Red is what you have now. Green is what comes
															back.
															{file.truncated ? " Long file, cut short here." : ""}
														</p>
														<ToolFileDiff
															background="var(--background)"
															className="cline-chat-selectable"
															newText={file.before ?? ""}
															oldText={file.after ?? ""}
															path={file.path}
														/>
													</div>
												) : null}
											</li>
										);
									})}
								</ul>
							</div>
						)
					) : null}
					{touchesFiles ? (
						<p className="text-muted-foreground text-xs" data-testid="restore-not-covered">
							This only puts back files in this folder. It cannot take back anything sent
							out (email, messages, posts), changes on other computers or websites, or
							programs the agent installed.
						</p>
					) : null}
				</section>

				{journal && onUndoRestore ? (
					<div
						className={cn(
							"flex items-center gap-2 rounded-md border px-3 py-2 text-sm",
							unfinished && "border-amber-500/60 bg-amber-500/10",
						)}
						data-testid="undo-last-restore"
					>
						<RotateCcw className="size-4 shrink-0" />
						<span className="flex-1">
							{unfinished
								? "A restore did not finish last time. You can put your files back as they were before it."
								: "You can undo the last files restore in this folder."}
						</span>
						<button
							className="rounded-md border px-2 py-1 hover:bg-muted/60 disabled:opacity-50"
							disabled={undoState === "working" || undoState === "done"}
							onClick={() => {
								setUndoState("working");
								onUndoRestore(journal.id)
									.then(() => {
										setUndoState("done");
										setJournal(null);
										onCancel();
									})
									.catch((err: unknown) =>
										setUndoState(
											err instanceof Error ? err.message : "Undo failed.",
										),
									);
							}}
							type="button"
						>
							{undoState === "working" ? "Undoing..." : "Undo last restore"}
						</button>
					</div>
				) : null}
				{undoState !== "idle" && undoState !== "working" && undoState !== "done" ? (
					<p className="text-destructive text-sm">{undoState}</p>
				) : null}

				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
						disabled={revertBlocked}
						onClick={() => onConfirm(mode)}
					>
						{mode === "summarize" ? "Summarize" : "Revert"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
