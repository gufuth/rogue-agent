"use client";

import { useSyncExternalStore } from "react";
import {
	isProviderPinned,
	pinProvider,
	unpinProvider,
} from "@/lib/routing/routing-settings";
import { routingSettingsStore } from "@/lib/routing/settings-store";

/**
 * Which OpenRouter provider served a reply, with a one-click pin. Pinning
 * sets Settings > Models and spending: preferred provider = this one and
 * failover off. Clicking again undoes it.
 */
export function ServedBy({ provider }: { provider: string }) {
	const settings = useSyncExternalStore(
		routingSettingsStore.subscribe,
		routingSettingsStore.get,
		routingSettingsStore.serverSnapshot,
	);
	const pinned = isProviderPinned(settings, provider);
	return (
		<span className="inline-flex shrink-0 items-center gap-1 text-xs leading-none text-muted-foreground/70">
			<span title="The provider OpenRouter used for this reply">
				Handled by {provider}
			</span>
			<button
				aria-pressed={pinned}
				className="rounded px-1 py-0.5 text-xs underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-1"
				onClick={() =>
					routingSettingsStore.set(
						pinned
							? unpinProvider(settings)
							: pinProvider(settings, provider),
					)
				}
				title={
					pinned
						? "Stop pinning: let OpenRouter pick the provider again"
						: `Send every request to ${provider} only, with no fallback`
				}
				type="button"
			>
				{pinned ? "Pinned. Unpin" : "Pin"}
			</button>
		</span>
	);
}
