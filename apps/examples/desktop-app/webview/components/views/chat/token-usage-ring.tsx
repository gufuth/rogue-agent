"use client";

import { AgentContextUsage, type AgentContextUsageData } from "@cline/ui";
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { formatCostUsd } from "@/hooks/use-session-history";

/**
 * The short text beside the ring: "62% left · $0.043". Context left is the
 * window minus input and output tokens, the same sum the ring uses. Either
 * part is left out when it is not known yet.
 */
export function formatUsageChip(usage: {
	tokensIn: number;
	tokensOut: number;
	contextWindow?: number;
	totalCost?: number;
}): string | null {
	const parts: string[] = [];
	const used = usage.tokensIn + usage.tokensOut;
	if (used > 0 && usage.contextWindow && usage.contextWindow > 0) {
		const left = Math.max(
			0,
			Math.round((1 - used / usage.contextWindow) * 100),
		);
		parts.push(`${left}% left`);
	}
	const cost = formatCostUsd(usage.totalCost);
	if (cost) parts.push(cost);
	return parts.length > 0 ? parts.join(" · ") : null;
}

/** Native popover, trigger styling, and cost formatting remain desktop-owned. */
export function TokenUsageRing({
	usage,
	kvCacheHitPct,
}: {
	usage: AgentContextUsageData & { totalCost?: number };
	kvCacheHitPct?: number;
}) {
	const baseChip = formatUsageChip(usage);
	const chip =
		typeof kvCacheHitPct === "number" && kvCacheHitPct >= 0
			? [baseChip, `KV ${Math.round(kvCacheHitPct)}%`].filter(Boolean).join(" · ") || null
			: baseChip;
	return (
		<AgentContextUsage usage={usage} costLabel={formatCostUsd(usage.totalCost)}>
			{({ triggerLabel, ring, details }) => (
				<Popover>
					<PopoverTrigger asChild>
						<Button
							aria-label={triggerLabel}
							className={
								chip
									? "h-7 shrink-0 gap-1.5 px-1.5 text-xs text-muted-foreground data-[state=open]:bg-surface-hover opacity-65 hover:opacity-100"
									: "size-7 shrink-0 p-0 text-muted-foreground data-[state=open]:bg-surface-hover opacity-65 hover:opacity-100"
							}
							id="token-usage"
							size={chip ? "xs" : "icon-sm"}
							type="button"
							variant="text"
						>
							{ring}
							{chip ? (
								<span data-testid="token-usage-chip" className="tabular-nums">
									{chip}
								</span>
							) : null}
						</Button>
					</PopoverTrigger>
					<PopoverContent
						align="end"
						className="w-80 p-0"
						id="token-usage-panel"
						side="top"
						sideOffset={8}
					>
						{details}
					</PopoverContent>
				</Popover>
			)}
		</AgentContextUsage>
	);
}
