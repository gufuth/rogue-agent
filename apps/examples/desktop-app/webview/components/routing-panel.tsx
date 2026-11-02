"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { RoutingBanner as RoutingBannerState } from "@/hooks/use-routing-engine";
import type { ModelProfileId } from "@/lib/model-profiles";
import { RETRY_BUTTON_LABEL } from "@/lib/routing/retry-policy";
import {
	type SpendSnapshot,
	spendSourceLabel,
} from "@/lib/routing/spend-ledger";
import type { RoutingEvent } from "@/lib/routing/types";
import { formatRoutingEventCost } from "@/lib/routing/format-cost";

const usd = (value: number) =>
	`$${value.toFixed(Math.abs(value) < 1 ? 3 : 2)}`;

/** Plain label for who started an event: "automatic" for app/SDK retries. */
export function initiatorLabel(initiator: RoutingEvent["initiator"]): string {
	return initiator === "auto" ? "automatic" : initiator;
}

/**
 * Live spend against the daily cap. Labelled "from OpenRouter" when every call
 * today was booked at the cost OpenRouter returned, "estimated" when the
 * figure was priced from the model catalog (OpenRouter returned no cost), and
 * "partly estimated" for a mix.
 */
export function SpendMeter({
	spend,
	dailyLimitUsd,
	totalBudgetUsd,
	onOpenSettings,
}: {
	spend: SpendSnapshot | null;
	dailyLimitUsd: number | null;
	totalBudgetUsd: number | null;
	onOpenSettings?: () => void;
}) {
	const today = spend?.todayUsd ?? 0;
	const source = spendSourceLabel(spend);
	const ratio = dailyLimitUsd ? today / dailyLimitUsd : 0;
	const tone =
		dailyLimitUsd !== null && ratio >= 1
			? "text-destructive"
			: ratio >= 0.8
				? "text-orange-600 dark:text-orange-400"
				: "text-muted-foreground";
	const lifetimeSource =
		spend && spend.lifetimeEstimatedUsd > 0 ? " (part estimated)" : "";
	const lifetime =
		spend && totalBudgetUsd !== null
			? ` Total ${usd(spend.lifetimeUsd)}${lifetimeSource} of ${usd(totalBudgetUsd)} key budget.`
			: "";
	const label =
		dailyLimitUsd === null
			? `${usd(today)} today (no cap)`
			: `${usd(today)} / ${usd(dailyLimitUsd)} today`;
	const tooltip =
		source === "from OpenRouter"
			? "Cost as reported by OpenRouter for each call."
			: source === "estimated"
				? "Estimated from model prices and token counts: OpenRouter returned no cost for these calls."
				: `Mostly as reported by OpenRouter; ${usd(spend?.todayEstimatedUsd ?? 0)} of it was estimated from model prices.`;
	return (
		<button
			aria-label={`Spend ${label}, ${source}.${lifetime} Open routing settings.`}
			className={`shrink-0 rounded-md px-2 py-1 font-mono text-xs transition-colors hover:bg-surface-hover ${tone}`}
			data-spend-source={source}
			data-testid="spend-meter"
			onClick={onOpenSettings}
			title={`${tooltip}${lifetime}`}
			type="button"
		>
			{label} <span className="opacity-70">{source}</span>
		</button>
	);
}

/**
 * One banner for every routing problem: what happened in plain words, and the
 * choices. Never switches models by itself; buttons are the user's decision.
 */
export function RoutingBanner({
	banner,
	onRetry,
	onTakeOver,
	onDismiss,
}: {
	banner: RoutingBannerState | null;
	onRetry: () => void;
	onTakeOver: (profileId: ModelProfileId) => void;
	onDismiss: () => void;
}) {
	if (!banner) return null;
	return (
		<output
			className="mx-auto mb-2 w-full max-w-3xl rounded-lg border border-border bg-surface px-3 py-2 text-sm"
			data-testid="routing-banner"
		>
			<p className="text-foreground">{banner.headline}</p>
			{banner.details ? (
				<details className="mt-1 text-xs text-muted-foreground" data-testid="routing-banner-details">
					<summary className="cursor-pointer select-none hover:text-foreground">
						Details
					</summary>
					<p className="cline-chat-selectable mt-1 whitespace-pre-wrap wrap-break-word">
						{banner.details}
					</p>
				</details>
			) : null}
			<div className="mt-2 flex flex-wrap items-center gap-2">
				{banner.retry ? (
					<Button onClick={onRetry} size="sm" type="button" variant="secondary">
						{RETRY_BUTTON_LABEL}
					</Button>
				) : null}
				{banner.candidates.map((profile, index) => (
					<Button
						className="h-auto min-w-0 max-w-full whitespace-normal py-1.5 text-left"
						key={profile.profileId}
						onClick={() => onTakeOver(profile.profileId)}
						size="sm"
						type="button"
						variant={index === 0 ? "default" : "secondary"}
					>
						Continue with {profile.displayName}
					</Button>
				))}
				<Button onClick={onDismiss} size="sm" type="button" variant="ghost">
					Dismiss
				</Button>
			</div>
		</output>
	);
}

/**
 * One-click takeover under a finished answer. Always available (no keyword
 * check on the reply), so a refusal the app cannot detect can still be handed
 * to the next model. Order from Kimi: Qwen, then DeepSeek.
 */
export function ContinueWithAnotherModel({
	visible,
	onContinue,
}: {
	visible: boolean;
	onContinue: () => void;
}) {
	if (!visible) return null;
	// Outlined so it reads as a button, and small so it can share a line with
	// the routing details instead of taking a row of its own (RoutingFooterRow).
	return (
		<Button
			className="ml-auto h-7 shrink-0 px-2.5 text-xs"
			data-testid="continue-another-model"
			onClick={onContinue}
			size="sm"
			title="Hands this task, with its history, to the next model. Use it if the answer was a refusal or went nowhere."
			type="button"
			variant="outline"
		>
			Continue with another model
		</Button>
	);
}

/**
 * One line above the composer that holds the routing details disclosure and
 * the "Continue with another model" button, so the pair costs one row of
 * height, not two. Renders nothing when both children are empty.
 */
export function RoutingFooterRow({
	children,
	hasContent,
}: {
	children: ReactNode;
	hasContent: boolean;
}) {
	if (!hasContent) return null;
	return (
		<div
			className="mx-auto mb-1 flex w-full max-w-3xl flex-wrap items-start justify-between gap-x-3 gap-y-1 px-3"
			data-testid="routing-footer-row"
		>
			{children}
		</div>
	);
}

/**
 * Diagnostics: every routing event for this session, newest last. Shows the
 * current model and provider, retry/switch events with reason and initiator,
 * and cost labelled estimated or confirmed.
 */
export function RoutingDiagnostics({
	events,
	currentModel,
	currentProvider,
}: {
	events: readonly RoutingEvent[];
	currentModel: string;
	currentProvider: string;
}) {
	if (events.length === 0) return null;
	return (
		<details
			className="min-w-0 flex-1 basis-60 py-1 text-xs text-muted-foreground"
			data-testid="routing-diagnostics"
		>
			<summary className="cursor-pointer select-none">
				Routing details ({events.length}) - {currentProvider} / {currentModel}
			</summary>
			<ul className="mt-1 space-y-1 font-mono">
				{events.map((event) => (
					<li key={event.id}>
						{new Date(event.at).toLocaleTimeString()} {event.type} (
						{event.reason}, {initiatorLabel(event.initiator)})
						{event.previous || event.next
							? ` ${event.previous?.modelId ?? "-"} -> ${event.next?.modelId ?? "-"}`
							: ""}
						{event.usage?.costUsd !== undefined
							? ` ${formatRoutingEventCost(
										{
											costUsd: event.usage.costUsd,
											costKind: event.usage.costKind,
										},
										event.type === "spend-limit-reached" ? "today" : "session",
									)}`
							: ""}
						{event.error
							? ` [${event.error.kind}${event.error.status ? ` ${event.error.status}` : ""}]`
							: ""}
						{event.notice ? ` - ${event.notice}` : ""}
					</li>
				))}
			</ul>
		</details>
	);
}
