"use client";

import { useEffect, useState } from "react";
import { Clock3, Loader2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOptionalWorkspaceRoot } from "@/contexts/workspace-context";
import { type GrantScope, grantKey } from "@/lib/approval-grants";
import {
	approvalButtonLabels,
	approvalReason,
	describeApprovalQuestion,
	describeApprovalTouch,
} from "@/lib/approval-touch-line";

/** Put the cursor in the message box so the owner can say what to do instead. */
function focusMessageBox(): void {
	if (typeof document === "undefined") return;
	requestAnimationFrame(() => {
		document.querySelector<HTMLTextAreaElement>('textarea[role="combobox"]')?.focus();
	});
}

export type ToolApprovalRequestItem = {
	requestId: string;
	sessionId: string;
	createdAt: string;
	toolCallId: string;
	toolName: string;
	input?: unknown;
	iteration?: number;
	agentId?: string;
	conversationId?: string;
};

export function formatApprovalTimestamp(raw: string): string {
	const parsed = new Date(raw);
	if (Number.isNaN(parsed.getTime())) {
		return "Pending now";
	}
	return parsed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatApprovalInput(input: unknown): string {
	if (input == null) {
		return "{}";
	}
	if (typeof input === "string") {
		return input;
	}
	try {
		return JSON.stringify(input, null, 2);
	} catch {
		return String(input);
	}
}

/** The raw request, closed by default so the card stays short and the buttons stay in view. */
export function ShowTheCommand({ input }: { input: unknown }) {
	return (
		<details className="mt-1" data-testid="approval-command">
			<summary
				className="cursor-pointer select-none text-[calc(11rem/15)] text-muted-foreground hover:text-foreground"
				title="The exact command or data Rogue Agent wants to run. You do not need it to decide."
			>
				Show the command
			</summary>
			<pre className="cline-chat-selectable mt-1 max-h-44 max-w-full overflow-auto whitespace-pre-wrap rounded-md border border-border bg-surface p-2 font-mono text-[calc(11rem/15)] text-foreground">
				{formatApprovalInput(input)}
			</pre>
		</details>
	);
}

/** Keys or clicks that land in the first moments after a card appears are ignored. */
export const APPROVAL_ARM_DELAY_MS = 400;

function useArmedIds(ids: readonly string[], delayMs: number): ReadonlySet<string> {
	const [armed, setArmed] = useState<ReadonlySet<string>>(() => new Set());
	const key = ids.join("|");
	useEffect(() => {
		if (delayMs <= 0) {
			setArmed(new Set(ids));
			return;
		}
		const timers = ids
			.filter((id) => !armed.has(id))
			.map((id) =>
				window.setTimeout(() => setArmed((prev) => new Set([...prev, id])), delayMs),
			);
		return () => {
			for (const t of timers) window.clearTimeout(t);
		};
		// biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the id list
	}, [key, delayMs]);
	return armed;
}

export function ToolApprovalPanel({
	items,
	pendingActions,
	requestErrors,
	onApprove,
	onReject,
	onApproveWithScope,
	armDelayMs = APPROVAL_ARM_DELAY_MS,
}: {
	items: ToolApprovalRequestItem[];
	pendingActions: Record<string, "approving" | "rejecting">;
	requestErrors: Record<string, string>;
	onApprove: (requestId: string) => void;
	onReject: (requestId: string) => void;
	/** Approve now and remember the choice for this chat or for good. */
	onApproveWithScope?: (requestId: string, scope: GrantScope) => void;
	armDelayMs?: number;
}) {
	const armed = useArmedIds(
		items.map((item) => item.requestId),
		armDelayMs,
	);
	const workspaceRoot = useOptionalWorkspaceRoot();
	return (
		<section
			className="rounded-xl border border-calm-ask/35 bg-calm-ask/12 p-3"
			data-testid="approval-panel"
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2 text-sm font-medium text-foreground">
					<ShieldAlert className="h-4 w-4 text-[var(--accent-11)]" />
					Okay to go ahead?
				</div>
				{items.length > 1 ? (
					<Button
						className="h-7 px-2.5 text-xs"
						disabled={items.some((i) => !armed.has(i.requestId) || pendingActions[i.requestId] !== undefined)}
						onClick={() => {
							for (const i of items) {
								if (armed.has(i.requestId) && !pendingActions[i.requestId]) {
									onApprove(i.requestId);
								}
							}
						}}
						size="sm"
						type="button"
						variant="secondary"
					>
						Approve all ({items.length})
					</Button>
				) : null}
			</div>
			<p className="mt-1 text-xs text-muted-foreground">
				Rogue Agent is asking before it does this. Nothing happens until you choose.
			</p>
			<div className="mt-3 flex flex-col gap-2">
				{items.map((item) => {
					const pendingAction = pendingActions[item.requestId];
					const error = requestErrors[item.requestId];
						const touch = {
							toolName: item.toolName,
							input: item.input,
							workspaceRoot,
						};
						const reason = approvalReason(item.input);
						const labels = approvalButtonLabels(item.toolName, item.input);
						const busy = pendingAction !== undefined || !armed.has(item.requestId);
					return (
							<section
								aria-busy={busy || undefined}
								className="rounded-lg border border-border bg-background/70 p-3"
								data-testid="approval-card"
								key={item.requestId}
							>
								<div className="flex items-start justify-between gap-2">
									<h3
										className="text-sm font-medium text-foreground"
										data-testid="approval-question"
									>
										{describeApprovalQuestion(touch)}
									</h3>
									<span className="inline-flex shrink-0 items-center gap-1 text-[calc(11rem/15)] text-muted-foreground">
										<Clock3 className="h-3 w-3" />
										{formatApprovalTimestamp(item.createdAt)}
									</span>
								</div>
								<div className="mt-1 text-xs text-muted-foreground">
									<span data-testid="approval-touch-line">
										{describeApprovalTouch(touch)}
									</span>
									{reason ? (
										<span className="mt-0.5 block" data-testid="approval-reason">
											Why: {reason}
										</span>
									) : null}
									<ShowTheCommand input={item.input} />
								</div>
								{error ? (
									<div className="mt-2 text-xs text-destructive" role="alert">
										{error}
									</div>
								) : null}
								<div className="mt-3 flex flex-wrap items-center gap-2">
									<Button
										disabled={busy}
										onClick={() => onReject(item.requestId)}
										size="sm"
										title="Skip this step. Nothing changes on your computer."
										type="button"
										variant="outline"
									>
										{pendingAction === "rejecting" ? (
											<Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
										) : null}
										{labels.reject}
									</Button>
									<Button
										disabled={busy}
										onClick={() => onApprove(item.requestId)}
										size="sm"
										title="Let it do this now. It runs right away."
										type="button"
									>
										{pendingAction === "approving" ? (
											<Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
										) : null}
										{labels.approve}
									</Button>
									<Button
										disabled={busy}
										onClick={() => {
											onReject(item.requestId);
											focusMessageBox();
										}}
										size="sm"
										title="Skip this step, then type what you want instead in the message box."
										type="button"
										variant="ghost"
									>
										No, tell it what to do differently
									</Button>
								</div>
								{onApproveWithScope && grantKey(item.toolName, item.input) ? (
									<div
										className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
										data-testid="approval-scope"
									>
										<span>Yes, and don't ask again for these:</span>
										<Button
											disabled={busy}
											onClick={() => onApproveWithScope(item.requestId, "chat")}
											size="sm"
											title="Approves this now, and approves the same kind of step in this chat without asking. Deleting, moving files and system tools always ask."
											type="button"
											variant="ghost"
										>
											For this chat
										</Button>
										<Button
											disabled={busy}
											onClick={() => onApproveWithScope(item.requestId, "always")}
											size="sm"
											title="Approves this now, and approves the same kind of step in every chat. You can take this back in Settings. Deleting, moving files and system tools always ask."
											type="button"
											variant="ghost"
										>
											Always
										</Button>
									</div>
								) : null}
							</section>
						);
				})}
			</div>
		</section>
	);
}
