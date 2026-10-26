"use client";

import { type CSSProperties, memo, useState } from "react";
import type { MascotTheme, RogueMascotState } from "@/lib/rogue-mascot-state";
import { cn } from "@/lib/utils";
import {
	useDocumentHidden,
	useReducedMotion,
	useResolvedTheme,
} from "./environment";
import { MASCOT_SVG, MASCOT_SVG_INVERSE } from "./mascot-svgs.generated";
import "./rogue-mascot.css";

export type { RogueMascotState } from "@/lib/rogue-mascot-state";

/** Approved art for a state on a theme; dark surfaces get the inverse file. */
export function mascotMarkup(
	state: RogueMascotState,
	theme: MascotTheme,
): string {
	return theme === "dark" ? MASCOT_SVG_INVERSE[state] : MASCOT_SVG[state];
}

type Shown = { state: RogueMascotState; theme: MascotTheme };

function MascotLayer({
	shown,
	layer,
	onDone,
}: {
	shown: Shown;
	layer: "current" | "leaving";
	onDone?: () => void;
}) {
	return (
		<span
			className="rogue-mascot__layer"
			data-layer={layer}
			data-state={shown.state}
			data-theme={shown.theme}
			// biome-ignore lint/security/noDangerouslySetInnerHtml: verbatim brand SVGs generated at build time from webview/public/rogue-agent/assets/svg (mascot-svgs.generated.ts), never user data
			dangerouslySetInnerHTML={{
				__html: mascotMarkup(shown.state, shown.theme),
			}}
			onAnimationEnd={
				onDone
					? (event) => {
							// Only the layer's own fade, not a part animation bubbling up.
							if (event.target === event.currentTarget) onDone();
						}
					: undefined
			}
		/>
	);
}

export interface RogueMascotProps {
	state: RogueMascotState;
	/** Box edge in CSS px, or any CSS length (e.g. a clamp() sized by vh). */
	size?: number | string;
	/**
	 * Accessible name. Leave unset (decorative, aria-hidden) whenever visible
	 * status text next to the mascot already says the same thing, so screen
	 * readers do not hear it twice.
	 */
	label?: string;
	className?: string;
	/** Force a theme (tests, previews); defaults to the app's resolved theme. */
	theme?: MascotTheme;
}

/**
 * The Rogue Agent operative. Inline SVG so ANIMATION_SPEC.md motion can reach
 * the art's data-part groups; the art itself is never altered. State changes
 * crossfade in 160 ms; reduced motion swaps instantly.
 */
function RogueMascotImpl({
	state,
	size = 176,
	label,
	className,
	theme: themeOverride,
}: RogueMascotProps) {
	const resolvedTheme = useResolvedTheme();
	const theme = themeOverride ?? resolvedTheme;
	const reducedMotion = useReducedMotion();
	const documentHidden = useDocumentHidden();
	const [shown, setShown] = useState<Shown>({ state, theme });
	const [leaving, setLeaving] = useState<Shown | null>(null);

	// Derive the crossfade from the previous render (no effect, no timer). A
	// theme switch swaps instantly; only a state change fades.
	if (shown.state !== state || shown.theme !== theme) {
		setLeaving(
			shown.state !== state && !reducedMotion && !documentHidden ? shown : null,
		);
		setShown({ state, theme });
	}

	const edge = typeof size === "number" ? `${size}px` : size;
	const style: CSSProperties = { width: edge, height: edge };
	return (
		<span
			{...(label
				? { role: "img", "aria-label": label }
				: { "aria-hidden": true })}
			className={cn("rogue-mascot", className)}
			data-paused={documentHidden ? "" : undefined}
			data-reduced-motion={reducedMotion ? "" : undefined}
			data-state={shown.state}
			data-testid="rogue-mascot"
			data-theme={shown.theme}
			style={style}
		>
			{leaving ? (
				<MascotLayer
					key={`leaving-${leaving.state}`}
					layer="leaving"
					onDone={() => setLeaving(null)}
					shown={leaving}
				/>
			) : null}
			<MascotLayer
				key={`current-${shown.state}`}
				layer="current"
				shown={shown}
			/>
		</span>
	);
}

export const RogueMascot = memo(RogueMascotImpl);
