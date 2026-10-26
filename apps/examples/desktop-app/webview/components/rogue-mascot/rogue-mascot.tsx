"use client";

import { type CSSProperties, memo, useState } from "react";
import type { RogueMascotState } from "@/lib/rogue-mascot-state";
import { cn } from "@/lib/utils";
import { useDocumentHidden, useReducedMotion } from "./environment";
import { MASCOT_SVG } from "./mascot-svgs.generated";
import "./rogue-mascot.css";

export type { RogueMascotState } from "@/lib/rogue-mascot-state";

/**
 * Approved art for a state. The same black art in every theme: dark layouts
 * place it on the pale Agent Stage instead of inverting it.
 */
export function mascotMarkup(state: RogueMascotState): string {
	return MASCOT_SVG[state];
}

/**
 * Width / height of a state's art, read from its own viewBox. The mascot box
 * takes this ratio so the figure fills it and its feet sit on the box's
 * bottom edge (a square box letterboxes the wide Working pose and floats it).
 */
const aspectRatios = new Map<RogueMascotState, number>();
export function mascotAspectRatio(state: RogueMascotState): number {
	const cached = aspectRatios.get(state);
	if (cached !== undefined) return cached;
	const match = /viewBox="\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*"/.exec(
		MASCOT_SVG[state],
	);
	const width = Number(match?.[1]);
	const height = Number(match?.[2]);
	const ratio = width > 0 && height > 0 ? width / height : 1;
	aspectRatios.set(state, ratio);
	return ratio;
}

type Shown = { state: RogueMascotState };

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
			// biome-ignore lint/security/noDangerouslySetInnerHtml: verbatim brand SVGs generated at build time from webview/public/rogue-agent/assets/svg (mascot-svgs.generated.ts), never user data
			dangerouslySetInnerHTML={{
				__html: mascotMarkup(shown.state),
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
	/**
	 * The art's longer edge in CSS px, or any CSS length (e.g. a clamp() sized
	 * by vh). The other edge follows the state's own aspect ratio.
	 */
	size?: number | string;
	/**
	 * Accessible name. Leave unset (decorative, aria-hidden) whenever visible
	 * status text next to the mascot already says the same thing, so screen
	 * readers do not hear it twice.
	 */
	label?: string;
	className?: string;
}

/**
 * The Rogue Agent operative. Inline SVG so ANIMATION_SPEC.md motion can reach
 * the art's data-part groups; the art itself is never altered. State changes
 * crossfade in 160 ms; reduced motion swaps instantly. It never chooses art by
 * theme: put it inside a RogueStage wherever the surface around it is dark.
 */
function RogueMascotImpl({
	state,
	size = 176,
	label,
	className,
}: RogueMascotProps) {
	const reducedMotion = useReducedMotion();
	const documentHidden = useDocumentHidden();
	const [shown, setShown] = useState<Shown>({ state });
	const [leaving, setLeaving] = useState<Shown | null>(null);

	// Derive the crossfade from the previous render (no effect, no timer).
	if (shown.state !== state) {
		setLeaving(!reducedMotion && !documentHidden ? shown : null);
		setShown({ state });
	}

	const edge = typeof size === "number" ? `${size}px` : size;
	const ratio = mascotAspectRatio(shown.state);
	const style: CSSProperties =
		ratio >= 1
			? { width: edge, aspectRatio: String(ratio) }
			: { height: edge, aspectRatio: String(ratio) };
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
