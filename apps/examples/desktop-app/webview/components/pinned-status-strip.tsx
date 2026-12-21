"use client";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { LiveTurnTelemetry } from "@/hooks/use-chat-session";
import type { ChatMessage } from "@/lib/chat-schema";
import type { GpuMemorySnapshot } from "@/lib/desktop-client";
import { isLocalProvider } from "@/lib/local-providers";
import type { AdvisorOption } from "@/lib/model-advisor";
import { getModelProfile } from "@/lib/model-profiles";
import type { Plan } from "@/lib/plan-state";
import { derivePinnedStripState } from "@/lib/run-progress";
import { cn } from "@/lib/utils";
import { Activity, AlertTriangle, Cloud, RefreshCw, Square } from "lucide-react";
import { useEffect, useState } from "react";

export type PinnedStatusStripProps = {
	status: string;
	providerId: string;
	modelId: string;
	telemetry: LiveTurnTelemetry;
	plan?: Plan | null;
	messages: ChatMessage[];
	pendingApprovals: number;
	pendingQuestions: number;
	contextUsed?: number | null;
	contextWindow?: number | null;
	gpuSnapshot?: GpuMemorySnapshot | null;
	gpuBaselineSharedMb?: number | null;
	onStop?: () => void;
	onSwitchToCloud?: (option: AdvisorOption) => void;
	onRetry?: () => void;
	className?: string;
};

const CLOUD_FALLBACK_OPTION: AdvisorOption = (() => {
	const profile = getModelProfile("kimi-main");
	return {
		providerId: "openrouter",
		modelId: profile.openRouterModelId,
		displayName: "DeepSeek Flash",
		tierLabel: "Cloud · Cheap",
		reason: "Fast everyday cloud fallback to continue from here.",
	};
})();

function formatCompactTokens(value: number): string {
	if (value >= 1_000) {
		return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
	}
	return String(Math.round(value));
}

function ContextRing({
	ratio,
	used,
	usableBudget,
	tone,
}: {
	ratio: number;
	used: number;
	usableBudget: number;
	tone: "neutral" | "amber" | "red";
}) {
	const r = 6;
	const c = 2 * Math.PI * r;
	const offset = c * (1 - Math.min(1, Math.max(0, ratio)));
	const strokeClass =
		tone === "red"
			? "stroke-calm-fail"
			: tone === "amber"
				? "stroke-calm-ask"
				: "stroke-calm-t2";
	return (
		<span
			className="inline-flex shrink-0 items-center"
			data-testid="pinned-context-ring"
			data-tone={tone}
			title={`Context memory: ${formatCompactTokens(used)} / ${formatCompactTokens(usableBudget)} usable (${Math.round(ratio * 100)}%)`}
		>
			<svg aria-hidden="true" className="size-4 -rotate-90" viewBox="0 0 16 16">
				<circle
					className="stroke-calm-line"
					cx="8"
					cy="8"
					fill="none"
					r={r}
					strokeWidth="2"
				/>
				<circle
					className={cn("transition-all duration-200", strokeClass)}
					cx="8"
					cy="8"
					fill="none"
					r={r}
					strokeDasharray={c}
					strokeDashoffset={offset}
					strokeLinecap="round"
					strokeWidth="2"
				/>
			</svg>
		</span>
	);
}

export function PinnedStatusStrip({
	status,
	providerId,
	modelId,
	telemetry,
	plan,
	messages,
	pendingApprovals,
	pendingQuestions,
	contextUsed,
	contextWindow,
	gpuSnapshot,
	gpuBaselineSharedMb,
	onStop,
	onSwitchToCloud,
	onRetry,
	className,
}: PinnedStatusStripProps) {
	const [now, setNow] = useState(() => Date.now());
	const [popoverOpen, setPopoverOpen] = useState(false);

	const isBusy =
		status === "starting" || status === "running" || status === "stopping";

	useEffect(() => {
		if (!isBusy) return;
		setNow(Date.now());
		const id = window.setInterval(() => setNow(Date.now()), 1_000);
		return () => window.clearInterval(id);
	}, [isBusy]);

	const state = derivePinnedStripState({
		status,
		providerId,
		modelId,
		telemetry,
		plan,
		messages,
		pendingApprovals,
		pendingQuestions,
		contextUsed,
		contextWindow,
		gpuSnapshot,
		gpuBaselineSharedMb,
		now,
	});

	if (!state.visible) return null;

	const isLocal = isLocalProvider(providerId);
	const dotClass =
		state.tier === "stalled"
			? "bg-calm-fail"
			: state.tier === "slow_degraded" || state.tier === "awaiting_user"
				? "bg-calm-ask"
				: "bg-calm-live animate-pulse motion-reduce:animate-none";

	const pillSpeedText =
		state.liveTps !== null
			? `${Math.round(state.liveTps)} tok/s`
			: isLocal
				? "Local"
				: "Cloud";

	return (
		<div
			aria-busy={isBusy}
			aria-live="polite"
			className={cn(
				"relative mx-auto w-full max-w-3xl overflow-hidden rounded-t-lg border border-b-0 border-calm-line/80 bg-calm-s1/90 text-xs text-calm-t1 backdrop-blur-sm",
				className,
			)}
			data-tier={state.tier}
			data-testid="pinned-status-strip"
			role="status"
		>
			<div className="flex min-h-[40px] items-center justify-between gap-2 px-3 py-1.5">
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<span
						aria-hidden="true"
						className={cn("size-2 shrink-0 rounded-full", dotClass)}
					/>
					<span
						className="truncate font-medium text-calm-t1"
						data-testid="pinned-phase-label"
					>
						{state.phaseLabel}
					</span>
					{state.stepBadge ? (
						<span
							className="shrink-0 rounded bg-calm-s2 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-calm-t2"
							data-testid="pinned-step-badge"
						>
							{state.stepBadge}
						</span>
					) : null}
				</div>

				<div className="flex shrink-0 items-center gap-2">
					{state.contextRing ? <ContextRing {...state.contextRing} /> : null}

					<Popover onOpenChange={setPopoverOpen} open={popoverOpen}>
						<PopoverTrigger asChild>
							<button
								aria-label="Inspect live model telemetry"
								className="inline-flex items-center gap-1 rounded border border-calm-line/70 bg-calm-s2/70 px-1.5 py-0.5 text-[11px] tabular-nums text-calm-t2 transition-colors hover:bg-calm-s2 hover:text-calm-t1"
								data-testid="pinned-telemetry-trigger"
								title="Show live speed, memory, and connection details"
								type="button"
							>
								<Activity aria-hidden="true" className="size-3" />
								<span>{pillSpeedText}</span>
							</button>
						</PopoverTrigger>
						<PopoverContent
							align="end"
							className="w-72 rounded-lg border border-border bg-popover p-3 text-xs shadow-xl"
							data-testid="pinned-telemetry-popover"
							side="top"
							sideOffset={8}
						>
							<div className="mb-2 flex items-center justify-between border-b border-border pb-1.5">
								<span className="font-medium text-foreground">
									Live Telemetry
								</span>
								<span className="text-[11px] text-muted-foreground">
									{isLocal ? "Local" : "Cloud"}
								</span>
							</div>
							<dl className="space-y-1.5 text-[11px]">
								<div className="flex justify-between gap-2">
									<dt className="text-muted-foreground">Model</dt>
									<dd className="truncate font-mono text-foreground">
										{modelId || providerId}
									</dd>
								</div>
								<div className="flex justify-between gap-2">
									<dt className="text-muted-foreground">Speed</dt>
									<dd className="tabular-nums text-foreground">
										{state.liveTps !== null
											? `${state.liveTps.toFixed(1)} tok/s`
											: "Measuring…"}
									</dd>
								</div>
								<div className="flex justify-between gap-2">
									<dt className="text-muted-foreground">Tokens (this turn)</dt>
									<dd className="tabular-nums text-foreground">
										{state.thoughtTokens} thinking · {state.outputTokens} visible
									</dd>
								</div>
								{state.contextRing ? (
									<div className="flex justify-between gap-2">
										<dt className="text-muted-foreground">Usable Context</dt>
										<dd className="tabular-nums text-foreground">
											{formatCompactTokens(state.contextRing.used)} /{" "}
											{formatCompactTokens(state.contextRing.usableBudget)} (
											{Math.round(state.contextRing.ratio * 100)}%)
										</dd>
									</div>
								) : null}
								{isLocal && gpuSnapshot?.available ? (
									<div className="flex justify-between gap-2">
										<dt className="text-muted-foreground">GPU Memory</dt>
										<dd className="tabular-nums text-foreground">
											{(gpuSnapshot.dedicated_used_mb / 1024).toFixed(1)} /{" "}
											{(gpuSnapshot.dedicated_budget_mb / 1024).toFixed(1)} GB
											{" · "}Shared{" "}
											{(gpuSnapshot.shared_used_mb / 1024).toFixed(1)} GB
										</dd>
									</div>
								) : null}
								<div className="flex justify-between gap-2">
									<dt className="text-muted-foreground">Last heartbeat</dt>
									<dd className="tabular-nums text-foreground">
										{state.lastHeartbeatAgeSec !== null
											? `${state.lastHeartbeatAgeSec}s ago`
											: "Waiting"}
									</dd>
								</div>
							</dl>
						</PopoverContent>
					</Popover>

					{onStop ? (
						<button
							className="inline-flex items-center gap-1 rounded border border-calm-line px-2 py-0.5 text-[11px] font-medium text-calm-t1 transition-colors hover:bg-calm-s2"
							data-testid="pinned-stop-button"
							onClick={onStop}
							title="Stop the run (Esc). Partial output and your draft are kept."
							type="button"
						>
							<Square aria-hidden="true" className="size-2.5" />
							<span>Stop (Esc)</span>
						</button>
					) : null}
				</div>
			</div>

			{state.escalationReason ? (
				<div
					className={cn(
						"flex flex-wrap items-center justify-between gap-2 border-t px-3 py-1.5 text-[11px]",
						state.tier === "stalled"
							? "border-calm-fail/30 bg-calm-fail/10 text-calm-t1"
							: "border-calm-ask/30 bg-calm-ask/10 text-calm-t1",
					)}
					data-testid="pinned-escalation-row"
				>
					<span className="flex min-w-0 flex-1 items-center gap-1.5">
						<AlertTriangle
							aria-hidden="true"
							className={cn(
								"size-3.5 shrink-0",
								state.tier === "stalled" ? "text-calm-fail" : "text-calm-ask",
							)}
						/>
						<span className="truncate">{state.escalationReason}</span>
					</span>
					<div className="flex shrink-0 items-center gap-1.5">
						{isLocal && onSwitchToCloud ? (
							<button
								className="inline-flex items-center gap-1 rounded bg-[var(--accent-9)] px-2 py-0.5 font-medium text-white transition-opacity hover:opacity-90"
								data-testid="pinned-switch-cloud-button"
								onClick={() => onSwitchToCloud(CLOUD_FALLBACK_OPTION)}
								type="button"
							>
								<Cloud aria-hidden="true" className="size-3" />
								<span>Switch to Cloud</span>
							</button>
						) : null}
						{state.tier === "stalled" && onRetry ? (
							<button
								className="inline-flex items-center gap-1 rounded border border-calm-line px-2 py-0.5 font-medium text-calm-t1 hover:bg-calm-s2"
								data-testid="pinned-retry-button"
								onClick={onRetry}
								type="button"
							>
								<RefreshCw aria-hidden="true" className="size-3" />
								<span>Retry</span>
							</button>
						) : null}
					</div>
				</div>
			) : null}

			{/* 2px dual-mode bottom hairline */}
			<div
				aria-hidden="true"
				className="h-[2px] w-full overflow-hidden bg-calm-line/50"
				data-hairline-mode={state.hairlineMode}
				data-testid="pinned-hairline"
			>
				{state.hairlineMode === "determinate" &&
				state.determinateRatio !== null ? (
					<div
						className="h-full bg-calm-live transition-all duration-200"
						style={{
							width: `${Math.round(state.determinateRatio * 100)}%`,
						}}
					/>
				) : state.hairlineMode === "frozen_red" ? (
					<div className="h-full w-full bg-calm-fail" />
				) : state.hairlineMode === "paused_amber" ? (
					<div className="h-full w-full bg-calm-ask/85" />
				) : (
					<div className="h-full w-1/3 animate-pulse bg-calm-live motion-reduce:w-full motion-reduce:animate-none" />
				)}
			</div>
		</div>
	);
}
