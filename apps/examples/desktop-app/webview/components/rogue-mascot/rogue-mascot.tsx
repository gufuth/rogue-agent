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
 * The final art (Build 21 package) sits on a shared 1024 x 1024 artboard with
 * a wide transparent margin. The app frames each pose to its drawn figure in
 * CODE, so the art files stay byte-identical: the box takes the frame's ratio
 * and the inline SVG is scaled and offset inside it. That keeps the feet on
 * the box's base and the Working pose from floating in a square.
 *
 * Frames are in artboard units. Measured from the vector itself (union of the
 * rendered bounds of every drawn element, strokes included, headless Edge),
 * cross-checked against the package's transparent PNGs, then widened by 12
 * units on the top and sides and 4 at the feet, rounded outward. Re-measure
 * if the art changes; rogue-mascot.test.tsx checks the frames stay inside
 * the viewBox.
 */
export const MASCOT_FRAME: Record<
	RogueMascotState,
	{ x: number; y: number; w: number; h: number }
> = {
	idle: { x: 117, y: 144, w: 771, h: 720 },
	listening: { x: 101, y: 110, w: 867, h: 791 },
	working: { x: 94, y: 362, w: 820, h: 425 },
	approval: { x: 100, y: 150, w: 808, h: 724 },
	done: { x: 109, y: 243, w: 807, h: 657 },
	// 6 extra units on the right make this frame square: every frame is at
	// least as wide as tall, so a "100%" size (the status bay) always sizes by
	// width, as every pose did before.
	error: { x: 64, y: 93, w: 793, h: 793 },
};

/** Artboard edge of the final art (its viewBox is 0 0 1024 1024). */
export const MASCOT_ARTBOARD = 1024;

/**
 * Width / height of a state's framed figure. The mascot box takes this ratio
 * so the figure fills it and its feet sit on the box's bottom edge.
 */
export function mascotAspectRatio(state: RogueMascotState): number {
	const frame = MASCOT_FRAME[state];
	return frame.w / frame.h;
}

/** Places the full-artboard SVG so only the state's frame fills the layer. */
function frameStyle(state: RogueMascotState): CSSProperties {
	const { x, y, w, h } = MASCOT_FRAME[state];
	const pct = (value: number) => `${(value * 100).toFixed(4)}%`;
	return {
		"--ra-art-left": pct(-x / w),
		"--ra-art-top": pct(-y / h),
		"--ra-art-width": pct(MASCOT_ARTBOARD / w),
		"--ra-art-height": pct(MASCOT_ARTBOARD / h),
	} as CSSProperties;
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
			style={frameStyle(shown.state)}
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
