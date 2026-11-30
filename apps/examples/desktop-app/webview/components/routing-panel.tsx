"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { RoutingBanner as RoutingBannerState } from "@/hooks/use-routing-engine";
import type { AdvisorOption } from "@/lib/model-advisor";
import type { ModelProfileId } from "@/lib/model-profiles";
import { RETRY_BUTTON_LABEL } from "@/lib/routing/retry-policy";
import {
	type SpendSnapshot,
	spendSourceLabel,
} from "@/lib/routing/spend-ledger";
import type { RoutingEvent } from "@/lib/routing/types";
import { formatRoutingEventCost } from "@/lib/routing/format-cost";

import {
	formatSpendToday,
	formatSpendUsd as usd,
} from "@/lib/routing/spend-today";

/** Plain words for each routing event, used when it carries no notice of its own. */
const ROUTING_EVENT_PLAIN: Record<RoutingEvent["type"], string> = {
	"session-routed": "Picked a model for this chat.",
	"error-classified": "The model hit a problem.",
	"retry-offered": "Offered to try again.",
	"retry-started": "Tried again.",
	"model-unavailable": "The model was not available.",
	"takeover-offered": "Offered to switch to another model.",
	takeover: "Switched to another model.",
	"model-switched": "Switched model.",
	"takeover-blocked": "Could not switch models.",
	"spend-limit-reached": "Stopped at the daily spend limit.",
	cancelled: "Stopped.",
	"provider-retried": "Resent the request after a hiccup.",
	"provider-filtered": "The provider blocked the answer.",
};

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
	historyNotSaved = false,
}: {
	spend: SpendSnapshot | null;
	dailyLimitUsd: number | null;
	totalBudgetUsd: number | null;
	onOpenSettings?: () => void;
	/** The browser refused to store spend; the figure covers this session only. */
	historyNotSaved?: boolean;
}) {
	const today = spend?.todayUsd ?? 0;
	const source = spendSourceLabel(spend);
	const ratio = dailyLimitUsd ? today / dailyLimitUsd : 0;
	const tone =
		dailyLimitUsd !== null && ratio >= 1
			? "text-destructive"
			: ratio >= 0.8
				? "text-[var(--ra-risk)]"
				: "text-muted-foreground";
	const lifetimeSource =
		spend && spend.lifetimeEstimatedUsd > 0 ? " (part estimated)" : "";
	const lifetime =
		spend && totalBudgetUsd !== null
			? ` Total ${usd(spend.lifetimeUsd)}${lifetimeSource} of ${usd(totalBudgetUsd)} key budget.`
			: "";
	const label =
		dailyLimitUsd === null
			? `${formatSpendToday(spend)} (no cap)`
			: formatSpendToday(spend, dailyLimitUsd);
	const unsavedNote = historyNotSaved
		? " Spend history is not being saved, so this figure may reset when the app closes."
		: "";
	const tooltip =
		source === "from OpenRouter"
			? "Cost as reported by OpenRouter for each call."
			: source === "estimated"
				? "Estimated from model prices and token counts: OpenRouter returned no cost for these calls."
				: `Mostly as reported by OpenRouter; ${usd(spend?.todayEstimatedUsd ?? 0)} of it was estimated from model prices.`;
	return (
		<button
			aria-label={`${label}, ${source}.${lifetime}${unsavedNote} Open routing settings.`}
			className={`shrink-0 rounded-md px-2 py-1 text-xs transition-colors hover:bg-surface-hover ${tone}`}
			data-spend-source={source}
			data-testid="spend-meter"
			onClick={onOpenSettings}
			title={`${tooltip}${lifetime}${unsavedNote}`}
			type="button"
		>
			{label}
			{source === "from OpenRouter" ? null : (
				<span className="ml-1 opacity-70">{source}</span>
			)}
			{historyNotSaved ? (
				<span className="ml-1 text-[var(--ra-risk)]">not saved</span>
			) : null}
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
	onTakeOverOption,
	onDismiss,
}: {
	banner: RoutingBannerState | null;
	onRetry: () => void;
	onTakeOver: (profileId: ModelProfileId) => void;
	onTakeOverOption?: (option: AdvisorOption) => void;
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
				{onTakeOverOption
					? (banner.escalationOptions ?? []).map((option, index) => (
							<Button
								className="h-auto min-w-0 max-w-full whitespace-normal py-1.5 text-left"
								key={`${option.providerId}:${option.modelId}`}
								onClick={() => onTakeOverOption(option)}
								size="sm"
								title={option.reason}
								type="button"
								variant={
									banner.candidates.length === 0 && index === 0
										? "default"
										: "secondary"
								}
							>
								Switch to {option.displayName} ({option.tierLabel})
							</Button>
						))
					: null}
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
			className="ml-auto h-6 shrink-0 px-2 text-[12px] text-calm-t3 hover:text-calm-t1"
			data-testid="continue-another-model"
			onClick={onContinue}
			size="sm"
			title="Hands this task, with its history, to the next model. Use it if the answer was a refusal or went nowhere."
			type="button"
			variant="ghost"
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
			className="min-w-0 flex-1 basis-60 py-0.5 text-[12px] text-calm-t3"
			data-testid="routing-diagnostics"
		>
			<summary
				className="cursor-pointer select-none"
				title="What the app did on its own: retries, model switches and spend stops."
			>
				What the app did on its own ({events.length})
			</summary>
			<p className="mt-1">
				Model in use: {currentProvider} / {currentModel}
			</p>
			<ul className="mt-1 space-y-1">
				{events.map((event) => (
					<li key={event.id}>
						{new Date(event.at).toLocaleTimeString()}{" "}
						{event.notice ?? ROUTING_EVENT_PLAIN[event.type]}
						{event.previous || event.next
							? ` (${event.previous?.modelId ?? "none"} to ${event.next?.modelId ?? "none"})`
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
							? ` Problem: ${event.error.kind}${event.error.status ? ` (${event.error.status})` : ""}.`
							: ""}
						{event.initiator === "auto" ? " The app did this itself." : ""}
					</li>
				))}
			</ul>
		</details>
	);
}
