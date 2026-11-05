"use client";

import { ShieldCheck } from "lucide-react";

/** OpenRouter is the one provider where a key can carry its own spend limit and expiry. */
export function keySafetyTipFor(providerId?: string): string | null {
	return providerId?.trim().toLowerCase() === "openrouter"
		? "Tip: on openrouter.ai, give this key a spend limit (for now, $20). It can have no expiry date. If the key ever leaks, the limit caps the damage."
		: null;
}

export function KeySafetyTip({ providerId }: { providerId?: string }) {
	const text = keySafetyTipFor(providerId);
	if (!text) return null;
	return (
		<p
			className="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground"
			data-testid="key-safety-tip"
		>
			<ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
			<span>{text}</span>
		</p>
	);
}
