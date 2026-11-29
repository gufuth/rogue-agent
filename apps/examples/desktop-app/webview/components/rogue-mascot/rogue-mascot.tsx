"use client";

import { type CSSProperties, memo, useId, useState } from "react";
import type { RogueMascotState } from "@/lib/rogue-mascot-state";
import { cn } from "@/lib/utils";
import { FIGURE_FRAME } from "./rogue-figure";
import { useDocumentHidden, useReducedMotion } from "./environment";
import { FIGURE_SVG, MASCOT_SVG } from "./mascot-svgs.generated";
import "./rogue-mascot.css";

export type { RogueMascotState } from "@/lib/rogue-mascot-state";

/**
 * Approved art for a state. The same black art in every theme: dark layouts
 * place it on the dark Agent Stage instead of inverting it.
 */
export function mascotMarkup(state: RogueMascotState): string {
	return MASCOT_SVG[state];
}

/**
 * The v16 spy art (dark set) sits on a shared 1024 x 1024 artboard with a wide
 * transparent margin. The app frames each pose to its drawn figure in CODE,
 * so the art files stay byte-identical: the box takes the frame's ratio and
 * the inline SVG is scaled and offset inside it. That keeps the feet on the
 * box's base.
 *
 * Frames are in artboard units, measured from the rendered art (alpha bounds
 * of each SVG drawn at 1024 px, headless Chromium), then widened by 12 units
 * on the top and sides and 4 at the feet. Re-measure if the art changes;
 * rogue-mascot.test.tsx checks the frames stay inside the viewBox. Every pose
 * is taller than wide, so a size is the figure's height.
 */
export const MASCOT_FRAME: Record<
	RogueMascotState,
	{ x: number; y: number; w: number; h: number }
> = {
	idle: { x: 278, y: 82, w: 468, h: 876 },
	listening: { x: 260, y: 82, w: 526, h: 876 },
	working: { x: 225, y: 82, w: 573, h: 876 },
	approval: { x: 258, y: 82, w: 717, h: 876 },
	done: { x: 278, y: 82, w: 678, h: 876 },
	error: { x: 230, y: 77, w: 646, h: 881 },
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

/** Stable 0-5 value from a React id, for the per-instance blink offset. */
function seedFromId(id: string): number {
	let hash = 0;
	for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
	return Math.abs(hash % 50) / 10;
}

/** The away figure is a layer in the same box: it crossfades like a pose. */
type Shown = { state: RogueMascotState; away: boolean; enter: boolean };

function shownFrame(shown: Shown) {
	return shown.away ? FIGURE_FRAME.away : MASCOT_FRAME[shown.state];
}

function shownMarkup(shown: Shown): string {
	if (!shown.away) return mascotMarkup(shown.state);
	if (!shown.enter) return FIGURE_SVG.away;
	return FIGURE_SVG.away.replace(
		/^<svg ([^>]*?)class="([^"]*)"/,
		(_all, pre, cls) => `<svg ${pre}class="${cls} ra-enter"`,
	);
}

function shownLayerStyle(shown: Shown): CSSProperties {
	const { x, y, w, h } = shownFrame(shown);
	const pct = (value: number) => `${(value * 100).toFixed(4)}%`;
	return {
		"--ra-art-left": pct(-x / w),
		"--ra-art-top": pct(-y / h),
		"--ra-art-width": pct(MASCOT_ARTBOARD / w),
		"--ra-art-height": pct(MASCOT_ARTBOARD / h),
	} as CSSProperties;
}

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
			data-away={shown.away ? "" : undefined}
			style={shownLayerStyle(shown)}
			// biome-ignore lint/security/noDangerouslySetInnerHtml: verbatim brand SVGs generated at build time from webview/public/rogue-agent/assets/svg (mascot-svgs.generated.ts), never user data
			dangerouslySetInnerHTML={{
				__html: shownMarkup(shown),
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
	 * The figure's height in CSS px, or any CSS length (e.g. a clamp() sized
	 * by vh). The width follows the state's own aspect ratio.
	 */
	size?: number | string;
	/**
	 * Accessible name. Leave unset (decorative, aria-hidden) whenever visible
	 * status text next to the mascot already says the same thing, so screen
	 * readers do not hear it twice.
	 */
	label?: string;
	className?: string;
	/** The user is not watching: the away figure takes over the same box. */
	away?: boolean;
	/** Play the away slide-in as it takes over (the window just lost focus). */
	awayEnter?: boolean;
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
	away = false,
	awayEnter = false,
}: RogueMascotProps) {
	const reducedMotion = useReducedMotion();
	const documentHidden = useDocumentHidden();
	const [shown, setShown] = useState<Shown>({
		state,
		away,
		enter: away && awayEnter,
	});
	const [leaving, setLeaving] = useState<Shown | null>(null);

	// A per-instance 0-5 s seed shifts the blink so figures never blink in sync.
	const seed = seedFromId(useId());

	// Derive the crossfade from the previous render (no effect, no timer).
	// A state change while a crossfade is still running swaps without a new
	// fade, so quick changes never stack layers.
	if (shown.state !== state || shown.away !== away) {
		setLeaving(
			!reducedMotion && !documentHidden && !leaving ? shown : null,
		);
		setShown({ state, away, enter: away && awayEnter });
	}
	// A hidden window never finishes a fade (animations pause): drop the old layer.
	if (documentHidden && leaving) setLeaving(null);

	const edge = typeof size === "number" ? `${size}px` : size;
	const frame = shownFrame(shown);
	const ratio = frame.w / frame.h;
	const style = {
		...(ratio >= 1
			? { width: edge, aspectRatio: String(ratio) }
			: { height: edge, aspectRatio: String(ratio) }),
		"--ra-seed": seed,
	} as unknown as CSSProperties;
	return (
		<span
			{...(label
				? { role: "img", "aria-label": label }
				: { "aria-hidden": true })}
			className={cn("rogue-mascot", className)}
			data-paused={documentHidden ? "" : undefined}
			data-reduced-motion={reducedMotion ? "" : undefined}
			data-away={shown.away ? "" : undefined}
			data-state={shown.state}
			data-testid="rogue-mascot"
			style={style}
		>
			{leaving ? (
				<MascotLayer
					key={`leaving-${leaving.away ? "away" : leaving.state}`}
					layer="leaving"
					onDone={() => setLeaving(null)}
					shown={leaving}
				/>
			) : null}
			<MascotLayer
				key={`current-${shown.away ? "away" : shown.state}`}
				layer="current"
				shown={shown}
			/>
		</span>
	);
}

export const RogueMascot = memo(RogueMascotImpl);
