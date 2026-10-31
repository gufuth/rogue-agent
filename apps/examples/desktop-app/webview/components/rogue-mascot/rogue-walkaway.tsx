"use client";

import { type CSSProperties, memo } from "react";
import { cn } from "@/lib/utils";
import { useDocumentHidden, useReducedMotion } from "./environment";
import { WALKAWAY_SVG } from "./mascot-svgs.generated";
import "./rogue-mascot.css";

/**
 * The walk-away figure (brand/mascot WALKAWAY.md, revision 2): the operative
 * leaving with hands in pockets. It is not a status and never follows agent
 * state; the app shows it on About only. Framed in code like the six poses
 * (alpha bounds of the art at 1024 px, widened 12 units on top and sides, 4 at
 * the feet), so the art file stays byte-identical.
 */
export const WALKAWAY_FRAME = { x: 280, y: 122, w: 464, h: 834 } as const;

const ARTBOARD = 1024;

export interface RogueWalkawayProps {
	/** The figure's height in CSS px or any CSS length. */
	size?: number | string;
	/** Accessible name; leave unset when nearby text already says it. */
	label?: string;
	className?: string;
}

function RogueWalkawayImpl({
	size = 176,
	label,
	className,
}: RogueWalkawayProps) {
	const reducedMotion = useReducedMotion();
	const documentHidden = useDocumentHidden();
	const { x, y, w, h } = WALKAWAY_FRAME;
	const pct = (value: number) => `${(value * 100).toFixed(4)}%`;
	const layerStyle = {
		"--ra-art-left": pct(-x / w),
		"--ra-art-top": pct(-y / h),
		"--ra-art-width": pct(ARTBOARD / w),
		"--ra-art-height": pct(ARTBOARD / h),
	} as CSSProperties;
	const edge = typeof size === "number" ? `${size}px` : size;
	return (
		<span
			{...(label
				? { role: "img", "aria-label": label }
				: { "aria-hidden": true })}
			className={cn("rogue-mascot", className)}
			data-paused={documentHidden ? "" : undefined}
			data-reduced-motion={reducedMotion ? "" : undefined}
			data-state="walkaway"
			data-testid="rogue-walkaway"
			style={{ height: edge, aspectRatio: String(w / h) }}
		>
			<span
				className="rogue-mascot__layer"
				data-layer="current"
				style={layerStyle}
				// biome-ignore lint/security/noDangerouslySetInnerHtml: verbatim brand SVG generated at build time from webview/public/rogue-agent/assets/svg/walkaway.svg, never user data
				dangerouslySetInnerHTML={{ __html: WALKAWAY_SVG }}
			/>
		</span>
	);
}

export const RogueWalkaway = memo(RogueWalkawayImpl);
