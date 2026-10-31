"use client";

import type { ReactNode } from "react";
import type { RogueMascotState } from "@/lib/rogue-mascot-state";
import { cn } from "@/lib/utils";
import { RogueMascot } from "./rogue-mascot";
import { RogueWalkaway } from "./rogue-walkaway";

/**
 * Agent Stage sizes (DARK_MODE_ART_DIRECTION.md, "Geometry and composition"):
 * - hero: welcome / About, 16 px radius, 24-32 px padding
 * - panel: empty states and onboarding, 12 px radius, 16-20 px padding
 * - status: the flush left bay of a RogueStatusModule, square shared edge
 */
export type RogueStageVariant = "hero" | "panel" | "status";

export interface RogueStageProps {
	/** Real agent state from the one mapping in lib/rogue-mascot-state.ts. */
	state: RogueMascotState;
	variant?: RogueStageVariant;
	/** Mascot height (any CSS length); defaults per variant. */
	mascotSize?: number | string;
	/** Accessible name for the mascot; leave unset when nearby text says it. */
	mascotLabel?: string;
	/**
	 * Show the visible "Error" label under the mascot on the Stage, in the same
	 * orange as the art's "!" (#B65008, 4.64:1 on the Stage) in both themes.
	 * It is aria-hidden: the module's live text carries the state.
	 */
	showErrorLabel?: boolean;
	className?: string;
	/** Show the walk-away figure (About only) instead of a state pose. */
	figure?: "walkaway";
	/** Stage content before the mascot (e.g. the Alias R on About). */
	children?: ReactNode;
	/** Stage content after the mascot (e.g. About's line). Text here uses ink. */
	after?: ReactNode;
}

const DEFAULT_MASCOT_SIZE: Record<RogueStageVariant, number | string> = {
	hero: 176,
	panel: 112,
	status: 96,
};

/**
 * The pale Agent Stage: the same #F3F5F7 field in light and dark, so the one
 * black mascot never sits bare on a dark surface and never inverts. A layout
 * part, not a sticker: no outline, glow or shadow, and it never animates.
 * Visual composition only; it never derives state.
 */
export function RogueStage({
	state,
	variant = "panel",
	mascotSize,
	mascotLabel,
	showErrorLabel = false,
	figure,
	className,
	children,
	after,
}: RogueStageProps) {
	return (
		<div
			className={cn("ra-stage", `ra-stage--${variant}`, className)}
			data-mascot-state={state}
			data-testid="rogue-stage"
		>
			{children}
			{figure === "walkaway" ? (
				<RogueWalkaway
					className="ra-stage__art"
					label={mascotLabel}
					size={mascotSize ?? DEFAULT_MASCOT_SIZE[variant]}
				/>
			) : (
				<RogueMascot
					className="ra-stage__art"
					label={mascotLabel}
					size={mascotSize ?? DEFAULT_MASCOT_SIZE[variant]}
					state={state}
				/>
			)}
			{showErrorLabel && state === "error" ? (
				<span
					aria-hidden="true"
					className="ra-stage__error-label"
					data-testid="rogue-stage-error-label"
				>
					Error
				</span>
			) : null}
			{after}
		</div>
	);
}

/**
 * Two-tone status module: a flush pale art bay on the left (124 px, 146 px
 * for the wide Working pose so the coat and laptop are not clipped) and the
 * app's native panel on the right for the real status text and controls.
 */
export function RogueStatusModule({
	state,
	className,
	children,
	...rest
}: {
	state: RogueMascotState;
	className?: string;
	children: ReactNode;
	"data-testid"?: string;
}) {
	return (
		<div
			className={cn("ra-status-module border bg-card", className)}
			data-mascot-state={state}
			data-testid={rest["data-testid"]}
		>
			<RogueStage showErrorLabel state={state} variant="status" />
			<div className="ra-status-module__content">{children}</div>
		</div>
	);
}
