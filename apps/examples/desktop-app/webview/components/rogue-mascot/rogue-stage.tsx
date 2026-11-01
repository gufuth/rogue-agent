"use client";

import type { ReactNode } from "react";
import type { RogueMascotState } from "@/lib/rogue-mascot-state";
import { cn } from "@/lib/utils";
import { RogueMascot } from "./rogue-mascot";
import { RogueFigure, type RogueFigureName } from "./rogue-figure";

/**
 * Agent Stage sizes (brand/mascot/DARK_SET.md):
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
	 * orange as the art's "!" (#F0782A, 6.7:1 on the Stage) in both themes.
	 * It is aria-hidden: the module's live text carries the state.
	 */
	showErrorLabel?: boolean;
	className?: string;
	/** Show a walk-family figure (presence, not status) instead of a pose. */
	figure?: RogueFigureName;
	/** away figure: play its slide-in once as it takes over from the pose. */
	figureEnter?: boolean;
	/** Stage content before the mascot (e.g. the Alias R on About). */
	children?: ReactNode;
	/** Stage content after the mascot (e.g. About's line). Text here uses ink. */
	after?: ReactNode;
}

const DEFAULT_MASCOT_SIZE: Record<RogueStageVariant, number | string> = {
	hero: 176,
	panel: 112,
	// 84 px, 72 px at <= 520 px: set on .ra-status-module in rogue-mascot.css.
	status: "var(--ra-status-fig, 84px)",
};

/**
 * The dark Agent Stage: the same #0F1115 field in light and dark themes, so
 * the lit charcoal mascot never sits on a bright surface. A layout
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
	figureEnter = false,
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
			{figure && figure !== "away" ? (
				<RogueFigure
					className="ra-stage__art"
					enter={figureEnter}
					figure={figure}
					label={mascotLabel}
					size={mascotSize ?? DEFAULT_MASCOT_SIZE[variant]}
				/>
			) : (
				<RogueMascot
					className="ra-stage__art"
					label={mascotLabel}
					size={mascotSize ?? DEFAULT_MASCOT_SIZE[variant]}
					state={state}
					away={figure === "away"}
					awayEnter={figureEnter}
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
 * Status card: the figure (84 px tall, a flex child with no fixed bay) and
 * the real status text beside it, sharing one centre line. The card hugs its
 * content (rogue-mascot.css, strip refine v2.1).
 */
export function RogueStatusModule({
	state,
	away = false,
	className,
	children,
	...rest
}: {
	state: RogueMascotState;
	/** The user is not watching: the away figure stands in for Working. */
	away?: boolean;
	className?: string;
	children: ReactNode;
	"data-testid"?: string;
}) {
	return (
		<div
			className={cn("ra-status-module border bg-card", className)}
			data-mascot-away={away ? "" : undefined}
			data-mascot-state={state}
			data-testid={rest["data-testid"]}
		>
			<RogueStage
				figure={away ? "away" : undefined}
				figureEnter={away}
				showErrorLabel
				state={state}
				variant="status"
			/>
			<div className="ra-status-module__content">{children}</div>
		</div>
	);
}
