"use client";

import { AgentChangesPanel } from "@cline/ui";
import { ToolFileDiff } from "@cline/ui/components/agent-chat/tool-diff";
import {
	AlertTriangle,
	Check,
	ChevronDown,
	ChevronRight,
	Send,
	Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	canUndo,
	changeWarning,
	createFileChangesClient,
	describeRevert,
	describeRevertAll,
	displayPath,
	type FileChangeContent,
	type FileChangeView,
	isActiveChange,
	needsForceToUndo,
	opLabel,
	statusLabel,
} from "@/lib/file-changes";
import { formatCommentBatch, type LineComment } from "@/lib/diff-comments";
import { buildReviewCard, type ReviewFile } from "@/lib/review-card";
import { CommentableDiff } from "./commentable-diff";

type ChangesPanelProps = {
	sessionId: string;
	cwd?: string;
	onClose: () => void;
	/** Called after every reload that follows an undo, so the header chip can follow. */
	onChanged?: () => void;
	/** Sends the batched line comments to the agent as one message. */
	onSendComments?: (message: string) => void;
	/** Injectable for tests; defaults to the sidecar. */
	client?: ReturnType<typeof createFileChangesClient>;
};

type Notice = { tone: "ok" | "warn"; text: string } | null;

/**
 * Every file change the agent made in this session, newest first, with a diff,
 * "Undo this change" and "Undo all changes in this task". Works in any folder:
 * the earlier content comes from the app's own journal, not from Git.
 */
export function ChangesPanel({
	sessionId,
	cwd,
	onClose,
	onChanged,
	onSendComments,
	client: injected,
}: ChangesPanelProps) {
	const client = useMemo(
		() => injected ?? createFileChangesClient(),
		[injected],
	);
	const [changes, setChanges] = useState<FileChangeView[]>([]);
	const [enabled, setEnabled] = useState(true);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<Notice>(null);
	const [confirmAll, setConfirmAll] = useState(false);
	const [contents, setContents] = useState<Map<string, FileChangeContent>>(
		() => new Map(),
	);
	const [comments, setComments] = useState<LineComment[]>([]);
	const [accepted, setAccepted] = useState<Set<string>>(() => new Set());
	// Changes whose text could not be read. They are not remembered as "gone":
	// the Retry button clears this and asks again.
	const [unreadable, setUnreadable] = useState<Set<string>>(() => new Set());

	// Everything above belongs to one session. When the session changes, drop it
	// all in the same render, so old rows, comments, accepted marks and an
	// "Undo anyway" question never reach the new session.
	const [ownerSessionId, setOwnerSessionId] = useState(sessionId);
	if (ownerSessionId !== sessionId) {
		setOwnerSessionId(sessionId);
		setChanges([]);
		setEnabled(true);
		setLoading(true);
		setBusy(false);
		setNotice(null);
		setConfirmAll(false);
		setContents(new Map());
		setComments([]);
		setAccepted(new Set());
		setUnreadable(new Set());
	}

	const refreshGeneration = useRef(0);
	const refresh = useCallback(async () => {
		const generation = ++refreshGeneration.current;
		try {
			const res = await client.list(sessionId);
			// A slower, older answer must not replace a newer one.
			if (generation !== refreshGeneration.current) return;
			setEnabled(res?.enabled !== false);
			setChanges(Array.isArray(res?.changes) ? res.changes : []);
		} catch (error) {
			if (generation !== refreshGeneration.current) return;
			setNotice({
				tone: "warn",
				text: `Could not load changes: ${error instanceof Error ? error.message : String(error)}`,
			});
		} finally {
			if (generation === refreshGeneration.current) setLoading(false);
		}
	}, [client, sessionId]);

	useEffect(() => {
		setLoading(true);
		void refresh();
		const onVisible = () => {
			if (document.visibilityState === "visible") {
				void refresh();
			}
		};
		const timer = window.setInterval(onVisible, 4000);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [refresh]);

	// The review card needs each active change's text to count its lines.
	useEffect(() => {
		const missing = changes.filter(
			(c) => isActiveChange(c) && !contents.has(c.id) && !unreadable.has(c.id),
		);
		if (missing.length === 0) return;
		let cancelled = false;
		void (async () => {
			const found: Array<[string, FileChangeContent]> = [];
			const failedIds: string[] = [];
			for (const c of missing) {
				try {
					found.push([c.id, await client.content(sessionId, c.id)]);
				} catch {
					failedIds.push(c.id);
				}
			}
			if (cancelled) return;
			if (failedIds.length > 0) {
				setUnreadable((prev) => new Set([...prev, ...failedIds]));
			}
			setContents((prev) => {
				const next = new Map(prev);
				for (const [id, value] of found) next.set(id, value);
				return next;
			});
		})();
		return () => {
			cancelled = true;
		};
	}, [changes, contents, unreadable, client, sessionId]);

	const card = useMemo(
		() => buildReviewCard(changes, contents, cwd),
		[changes, contents, cwd],
	);

	const rejectFile = async (file: ReviewFile) => {
		const norm = (path: string) => path.split("\\").join("/").toLowerCase();
		const key = norm(file.path);
		const targets = changes
			.filter((c) => isActiveChange(c) && norm(c.path) === key)
			.sort((a, b) => b.seq - a.seq);
		setBusy(true);
		let undone = 0;
		let stopped: string | null = null;
		try {
			for (const c of targets) {
				const res = await client.revert(sessionId, c.id, false);
				const text = describeRevert(res);
				if (!text.ok) {
					stopped = text.message;
					break;
				}
				undone += 1;
			}
		} catch (error) {
			stopped = error instanceof Error ? error.message : String(error);
		} finally {
			setBusy(false);
		}
		setNotice(
			stopped
				? {
						tone: "warn",
						text: `${file.label}: undid ${undone} of ${targets.length} edits, then stopped: ${stopped} Use "Undo this change" on the row below to decide.`,
					}
				: {
						tone: "ok",
						text: `${file.label}: all ${undone} edits undone.`,
					},
		);
		await refresh();
		onChanged?.();
	};

	const sendComments = () => {
		const message = formatCommentBatch(comments);
		if (!message || !onSendComments) return;
		onSendComments(message);
		setComments([]);
		setNotice({
			tone: "ok",
			text: "Comments sent to the agent as one message.",
		});
	};

	const ordered = useMemo(
		() => [...changes].sort((a, b) => b.seq - a.seq),
		[changes],
	);
	const activeCount = changes.filter(isActiveChange).length;
	const uncertainCount = changes.filter((c) => c.status === "uncertain").length;
	const fileCount = new Set(changes.map((c) => c.path)).size;

	const undoAll = async (force: boolean) => {
		setBusy(true);
		try {
			const res = await client.revertAll(sessionId, force);
			const text = describeRevertAll(res);
			if (res.result === "conflict" && !force) {
				setConfirmAll(true);
				setNotice({
					tone: "warn",
					text: `${text.message} Undo anyway to replace those newer edits; they will be saved in the app's recovery folder first.`,
				});
			} else {
				setConfirmAll(false);
				setNotice({ tone: text.ok ? "ok" : "warn", text: text.message });
			}
		} catch (error) {
			setNotice({
				tone: "warn",
				text: `Undo all failed: ${error instanceof Error ? error.message : String(error)}`,
			});
		} finally {
			setBusy(false);
			await refresh();
			onChanged?.();
		}
	};

	return (
		<AgentChangesPanel
			title="Changes in this task"
			fileCount={fileCount}
			onClose={onClose}
			renderScroll={(content) => (
				<ScrollArea className="min-h-0 flex-1">{content}</ScrollArea>
			)}
			notice={
				<div className="flex flex-col gap-2" data-testid="changes-notice">
					<div className="flex flex-wrap items-center gap-2">
						<span>
							{activeCount} active change{activeCount === 1 ? "" : "s"}
							{uncertainCount > 0
								? `, ${uncertainCount} interrupted (check below)`
								: ""}
						</span>
						<Button
							disabled={busy || activeCount === 0}
							onClick={() => void undoAll(false)}
							size="sm"
							type="button"
							variant="secondary"
						>
							<Undo2 className="h-3.5 w-3.5" />
							Undo all changes in this task
						</Button>
						{confirmAll && (
							<Button
								disabled={busy}
								onClick={() => void undoAll(true)}
								size="sm"
								type="button"
								variant="destructive"
							>
								Undo anyway
							</Button>
						)}
					</div>
					{notice && (
						<p
							className={
								notice.tone === "warn"
									? "text-orange-600 dark:text-orange-400"
									: "text-muted-foreground"
							}
							role="status"
						>
							{notice.text}
						</p>
					)}
					{unreadable.size > 0 && (
						<div className="flex flex-wrap items-center gap-2 text-orange-600 dark:text-orange-400">
							<span role="status">
								Could not read {unreadable.size === 1 ? "one file" : `${unreadable.size} files`}.
								Line counts may be low.
							</span>
							<Button
								onClick={() => setUnreadable(new Set())}
								size="sm"
								type="button"
								variant="outline"
							>
								Retry
							</Button>
						</div>
					)}
						{onSendComments && comments.length > 0 && (
							<div
								className="flex flex-wrap items-center gap-2"
								data-testid="comment-bar"
							>
								<span>
									{comments.length} comment{comments.length === 1 ? "" : "s"} ready
								</span>
								<Button
									onClick={sendComments}
									size="sm"
									type="button"
									variant="secondary"
								>
									<Send className="h-3.5 w-3.5" />
									Send {comments.length} to the agent
								</Button>
								<Button
									onClick={() => setComments([])}
									size="sm"
									type="button"
									variant="ghost"
								>
									Clear
								</Button>
							</div>
						)}
					<p className="text-muted-foreground">
						Covers files changed by the agent's edit tools. Changes made by
						shell commands, installs or other programs are not tracked.
					</p>
				</div>
			}
			emptyMessage={
				loading
					? "Loading changes..."
					: !enabled
						? "Change tracking is off in this build."
						: changes.length === 0
							? "No edits from the agent's edit tools recorded in this session yet."
							: undefined
			}
		>
				{card.files.length > 0 && (
					<ReviewCardView
						accepted={accepted}
						busy={busy}
						card={card}
						onAccept={(file) =>
							setAccepted((prev) => {
								const next = new Set(prev);
								next.add(`${file.path}@${file.revision}`);
								return next;
							})
						}
						onReject={(file) => void rejectFile(file)}
					/>
				)}
				<ul className="flex flex-col">
					{ordered.map((change) => (
					<ChangeRow
						busy={busy}
						change={change}
						client={client}
						cwd={cwd}
						key={change.id}
						onChanged={async (text) => {
							setNotice(text);
							await refresh();
							onChanged?.();
						}}
							comments={comments}
							onAddComment={
								onSendComments
									? (c) =>
											setComments((prev) => [
												...prev,
												{ ...c, id: `${Date.now()}-${prev.length}` },
											])
									: undefined
							}
							onRemoveComment={(id) =>
								setComments((prev) => prev.filter((c) => c.id !== id))
							}
							sessionId={sessionId}
							setBusy={setBusy}
						/>
				))}
			</ul>
		</AgentChangesPanel>
	);
}

function ChangeRow({
	change,
	cwd,
	sessionId,
	client,
	busy,
	setBusy,
	onChanged,
	comments,
	onAddComment,
	onRemoveComment,
}: {
	change: FileChangeView;
	cwd?: string;
	sessionId: string;
	client: ReturnType<typeof createFileChangesClient>;
	busy: boolean;
	setBusy: (busy: boolean) => void;
	onChanged: (notice: Notice) => Promise<void>;
	comments: readonly LineComment[];
	onAddComment?: (comment: Omit<LineComment, "id">) => void;
	onRemoveComment: (id: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const [content, setContent] = useState<FileChangeContent | null>(null);
	const [confirmForce, setConfirmForce] = useState(false);
	const confirmRef = useRef<HTMLDivElement>(null);
	// Once the user picked "Keep my edits", the orange "file changed after the
	// agent's edit" line has done its job. It stays hidden for that disk state;
	// Undo still asks again, and a different state (or a later agent change)
	// brings the warning back.
	const [keptDiskState, setKeptDiskState] = useState<string | null>(null);
	const [contentFailed, setContentFailed] = useState(false);
	const [contentAttempt, setContentAttempt] = useState(0);
	const keptEdits =
		keptDiskState !== null &&
		needsForceToUndo(change) &&
		keptDiskState === change.diskState;
	const warning = keptEdits ? null : changeWarning(change);

	// On a short window the confirm buttons appear below the visible part of
	// the list. Bring the whole row (file name, warning and buttons) into view;
	// a sticky bar here used to cover the very row being undone (Build 24).
	const rowRef = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (confirmForce) {
			rowRef.current?.scrollIntoView?.({ block: "nearest" });
			// Build 25, measured in Build 24 at 723x388: the row (140px) is taller
			// than the visible list (120px), so "nearest" aligned the row's top and
			// cut 12px off the confirm box (box bottom 196, list bottom 184). The
			// buttons matter most: bring the confirm box fully into view last.
			confirmRef.current?.scrollIntoView?.({ block: "nearest" });
		}
	}, [confirmForce]);
	const label = displayPath(change.path, cwd);

	useEffect(() => {
		if (!open || content) return;
		let cancelled = false;
		client
			.content(sessionId, change.id)
			.then((res) => {
				if (!cancelled) setContent(res);
			})
			.catch(() => {
				// Not remembered as "gone": the row offers Retry.
				if (!cancelled) setContentFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [open, content, client, sessionId, change.id, contentAttempt]);

	const undo = async (force: boolean) => {
		if (!force && needsForceToUndo(change)) {
			setKeptDiskState(null);
			setConfirmForce(true);
			return;
		}
		setBusy(true);
		try {
			const res = await client.revert(sessionId, change.id, force);
			if (res.result === "conflict" && !force) {
				setConfirmForce(true);
				return;
			}
			setConfirmForce(false);
			const text = describeRevert(res);
			await onChanged({ tone: text.ok ? "ok" : "warn", text: `${label}: ${text.message}` });
		} catch (error) {
			await onChanged({
				tone: "warn",
				text: `${label}: undo failed: ${error instanceof Error ? error.message : String(error)}`,
			});
		} finally {
			setBusy(false);
		}
	};

	return (
		<li
			className="border-b border-border px-4 py-2 text-xs"
			data-change-id={change.id}
			data-status={change.status}
			ref={rowRef}
		>
			<div className="flex items-center gap-2">
				<button
					aria-expanded={open}
					aria-label={`${open ? "Hide" : "Show"} diff for ${label}`}
					className="flex min-w-0 flex-1 items-center gap-1 text-left"
					onClick={() => setOpen((v) => !v)}
					type="button"
				>
					{open ? (
						<ChevronDown className="h-3.5 w-3.5 shrink-0" />
					) : (
						<ChevronRight className="h-3.5 w-3.5 shrink-0" />
					)}
					<span className="shrink-0 font-medium">{opLabel(change.op)}</span>
					<span className="truncate font-mono" title={change.path}>
						{label}
					</span>
				</button>
				<span
					className={
						change.status === "uncertain"
							? "shrink-0 rounded bg-orange-500/15 px-1.5 py-0.5 text-orange-700 dark:text-orange-300"
							: "shrink-0 rounded bg-secondary px-1.5 py-0.5 text-muted-foreground"
					}
				>
					{statusLabel(change)}
				</span>
				{isActiveChange(change) && (
					<Button
						disabled={busy || !canUndo(change)}
						onClick={() => void undo(false)}
						size="sm"
						title={warning ?? "Restore the file as it was before this change"}
						type="button"
						variant="ghost"
					>
						<Undo2 className="h-3.5 w-3.5" />
						Undo this change
					</Button>
				)}
			</div>
			{warning && (
				<p className="mt-1 flex items-start gap-1 text-orange-600 dark:text-orange-400">
					<AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
					{warning}
				</p>
			)}
			{confirmForce && (
				<div
					className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2"
					data-testid="confirm-undo-row"
					ref={confirmRef}
				>
					<span className="w-full">
						Replace the newer edits in <span className="font-mono">{label}</span>?
						They will be saved in the app's recovery folder first.
					</span>
					<Button
						disabled={busy}
						onClick={() => void undo(true)}
						size="sm"
						type="button"
						variant="destructive"
					>
						Undo anyway
					</Button>
					<Button
						onClick={() => {
							setConfirmForce(false);
							setKeptDiskState(change.diskState);
						}}
						size="sm"
						type="button"
						variant="outline"
					>
						Keep my edits
					</Button>
				</div>
			)}
			{change.status === "failed" && change.error && (
				<p className="mt-1 text-muted-foreground">Error: {change.error}</p>
			)}
{open && contentFailed && !content && (
				<p className="mt-1 flex items-center gap-2 text-orange-600 dark:text-orange-400">
					<span role="status">Could not read this file.</span>
					<Button
						onClick={() => {
							setContentFailed(false);
							setContentAttempt((n) => n + 1);
						}}
						size="sm"
						type="button"
						variant="outline"
					>
						Retry
					</Button>
				</p>
			)}
{open && (
				<ChangeDiff
					change={change}
					comments={comments.filter((c) => c.path === label)}
					content={content}
					label={label}
					onAddComment={onAddComment}
					onRemoveComment={onRemoveComment}
				/>
			)}
		</li>
	);
}

function ChangeDiff({
	change,
	content,
	label,
	comments,
	onAddComment,
	onRemoveComment,
}: {
	change: FileChangeView;
	content: FileChangeContent | null;
	label: string;
	comments: readonly LineComment[];
	onAddComment?: (comment: Omit<LineComment, "id">) => void;
	onRemoveComment: (id: string) => void;
}) {
	const [commenting, setCommenting] = useState(false);
	// An undone change no longer matches the file: do not keep showing its
	// lines as if they were still there.
	if (change.status === "reverted") {
		return (
			<p className="mt-2 text-muted-foreground" data-testid="undone-note">
				This change was undone. The file no longer has these edits.
			</p>
		);
	}
	if (!content) {
		return <p className="mt-2 text-muted-foreground">Loading what changed...</p>;
	}
	if (content.result !== "ok") {
		return <p className="mt-2 text-muted-foreground">Nothing to show.</p>;
	}
	if (content.binary) {
		return (
			<p className="mt-2 text-muted-foreground">
				Binary file: {change.beforeSize} bytes before, {change.afterSize} after.
			</p>
		);
	}
	if (content.before === null && change.op !== "create") {
		return (
			<p className="mt-2 text-muted-foreground">
				The earlier version was not saved, so no diff is shown.
			</p>
		);
	}
	return (
		<div className="mt-2">
			{content.truncated && (
				<p className="mb-1 text-muted-foreground">
					Large file: the diff shows the first 512 KB only.
				</p>
			)}
			{onAddComment && (
				<Button
					aria-pressed={commenting}
					className="mb-1"
					onClick={() => setCommenting((v) => !v)}
					size="sm"
					type="button"
					variant="ghost"
				>
					{commenting ? "Back to normal diff" : "Comment on lines"}
				</Button>
			)}
			{commenting && onAddComment ? (
				<CommentableDiff
					after={content.after}
					before={change.op === "create" ? null : content.before}
					comments={comments}
					onAdd={onAddComment}
					onRemove={onRemoveComment}
					path={label}
				/>
			) : (
				<ToolFileDiff
					background="var(--background)"
					className="cline-chat-selectable"
					newText={content.after ?? ""}
					oldText={change.op === "create" ? undefined : (content.before ?? "")}
					path={label}
				/>
			)}
		</div>
	);
}

function ReviewCardView({
	card,
	accepted,
	busy,
	onAccept,
	onReject,
}: {
	card: ReturnType<typeof buildReviewCard>;
	accepted: ReadonlySet<string>;
	busy: boolean;
	onAccept: (file: ReviewFile) => void;
	onReject: (file: ReviewFile) => void;
}) {
	return (
		<section
			aria-label="Review"
			className="border-b border-border px-4 py-3 text-xs"
			data-testid="review-card"
		>
			<p className="font-medium text-sm" data-testid="review-headline">
				{card.headline}
			</p>
			<ul className="mt-2 flex flex-col gap-1">
				{card.files.map((file) => {
					const done = accepted.has(`${file.path}@${file.revision}`);
					return (
						<li
							className="flex flex-col gap-0.5"
							data-accepted={done}
							data-testid="review-file"
							key={file.path}
						>
							<div className="flex items-center gap-2">
								<span className="truncate font-mono" title={file.path}>
									{file.label}
								</span>
								<span className="shrink-0 text-muted-foreground">
									{file.created ? "new" : file.deleted ? "deleted" : "edited"}
									{file.edits > 1 ? ` (${file.edits} edits)` : ""} +{file.additions}{" "}
									-{file.deletions}
								</span>
								<span className="ml-auto flex shrink-0 gap-1">
									{done ? (
										<span className="flex items-center gap-1 text-blue-600 dark:text-blue-300">
											<Check className="h-3.5 w-3.5" />
											Accepted
										</span>
									) : (
										<Button
											aria-label={`Accept ${file.label}`}
											onClick={() => onAccept(file)}
											size="sm"
											type="button"
											variant="ghost"
										>
											Accept
										</Button>
									)}
									<Button
										aria-label={`Reject ${file.label}`}
										disabled={busy}
										onClick={() => onReject(file)}
										size="sm"
										type="button"
										variant="ghost"
									>
										<Undo2 className="h-3.5 w-3.5" />
										Reject
									</Button>
								</span>
							</div>
							{file.flags.map((flag) => (
								<p
									className="flex items-start gap-1 text-orange-600 dark:text-orange-400"
									data-flag={flag.kind}
									key={flag.kind}
								>
									<AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
									{flag.text}
								</p>
							))}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
