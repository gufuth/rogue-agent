"use client";

import { type CSSProperties, memo } from "react";
import { cn } from "@/lib/utils";
import { useDocumentHidden, useReducedMotion } from "./environment";
import { FIGURE_SVG } from "./mascot-svgs.generated";
import "./rogue-mascot.css";

/**
 * The walk family (brand/mascot WALKAWAY.md): the operative seen from behind.
 * Presence, not status, so they never show a cue frame and never follow the
 * six-state mapping. away = the agent keeps working while you are not
 * watching; signoff = quit; hero = About; stroll = spare.
 */
export type RogueFigureName = keyof typeof FIGURE_SVG;

/**
 * Frames in 1024-artboard units, measured from the rendered dark art (alpha
 * bounds at 1024 px, headless-free WebView2 canvas), then widened 12 units on
 * top and sides and 4 at the feet. Same method as MASCOT_FRAME.
 */
export const FIGURE_FRAME: Record<
	RogueFigureName,
	{ x: number; y: number; w: number; h: number }
> = {
	away: { x: 247, y: 119, w: 529, h: 839 },
	signoff: { x: 272, y: 119, w: 480, h: 839 },
	hero: { x: 233, y: 129, w: 558, h: 829 },
	stroll: { x: 277, y: 120, w: 469, h: 838 },
};

const ARTBOARD = 1024;

export function figureAspectRatio(figure: RogueFigureName): number {
	const { w, h } = FIGURE_FRAME[figure];
	return w / h;
}

export interface RogueFigureProps {
	figure: RogueFigureName;
	/** The figure's height in CSS px or any CSS length. Use 160 px or more. */
	size?: number | string;
	/** Accessible name; leave unset when nearby text already says it. */
	label?: string;
	/** away: play the 0.9 s slide-in once (the window just lost attention). */
	enter?: boolean;
	/** signoff: play the bow and walk-off once. */
	leaving?: boolean;
	/** Fired when the figure's own exit animation ends. */
	onLeft?: () => void;
	className?: string;
}

function RogueFigureImpl({
	figure,
	size = 176,
	label,
	enter = false,
	leaving = false,
	onLeft,
	className,
}: RogueFigureProps) {
	const reducedMotion = useReducedMotion();
	const documentHidden = useDocumentHidden();
	const { x, y, w, h } = FIGURE_FRAME[figure];
	const pct = (value: number) => `${(value * 100).toFixed(4)}%`;
	const layerStyle = {
		"--ra-art-left": pct(-x / w),
		"--ra-art-top": pct(-y / h),
		"--ra-art-width": pct(ARTBOARD / w),
		"--ra-art-height": pct(ARTBOARD / h),
	} as CSSProperties;
	const edge = typeof size === "number" ? `${size}px` : size;
	// Classes the motion rules bind to sit on the art's root <svg>.
	const markup = FIGURE_SVG[figure]
		.replace(/^<svg ([^>]*?)class="([^"]*)"/, (_all, pre, cls) => {
			const extra = [enter && "ra-enter", leaving && "ra-leave"]
				.filter(Boolean)
				.join(" ");
			return `<svg ${pre}class="${cls}${extra ? ` ${extra}` : ""}"`;
		});
	return (
		<span
			{...(label
				? { role: "img", "aria-label": label }
				: { "aria-hidden": true })}
			className={cn("rogue-mascot", className)}
			data-figure={figure}
			data-paused={documentHidden ? "" : undefined}
			data-reduced-motion={reducedMotion ? "" : undefined}
			data-testid="rogue-figure"
			style={{ height: edge, aspectRatio: String(w / h) }}
		>
			<span
				className="rogue-mascot__layer"
				data-layer="current"
				onAnimationEnd={
					onLeft
						? (event) => {
								if (
									event.animationName === "ra-leave" &&
									event.target instanceof Element &&
									event.target.classList.contains("ra-fig")
								) {
									onLeft();
								}
							}
						: undefined
				}
				style={layerStyle}
				// biome-ignore lint/security/noDangerouslySetInnerHtml: verbatim brand SVG generated at build time from webview/public/rogue-agent/assets/svg, never user data
				dangerouslySetInnerHTML={{ __html: markup }}
			/>
		</span>
	);
}

export const RogueFigure = memo(RogueFigureImpl);
