"use client";

import { useEffect, useRef, useState } from "react";
import { desktopClient, isTauriAvailable } from "@/lib/desktop-client";
import {
	localDay,
	type PacingState,
	readPacing,
	updatePacing,
} from "@/lib/flavor-pacing";
import { readCharacterLines, useReducedMotion } from "./environment";
import { RogueFigure } from "./rogue-figure";

/** Sent by the native close handler when a plain quit starts. */
export const SIGNOFF_EVENT = "rogue-signoff";

export type SignoffLine = { title: string; detail: string | null };

/**
 * Copy decisions v3: the factual line comes first. S17-02 is the only quip
 * (at most once a calendar day); S17-04 and S17-06 are dropped. When any
 * schedule is on, the line is always plain and says what quitting means for
 * it: the app stops its Hub on quit, so no scheduled run starts while it is
 * closed (src-tauri main.rs, stop_keeping).
 */
export const SIGNOFF_PLAIN: SignoffLine = {
	title: "Closing the app.",
	detail: null,
};
export const SIGNOFF_QUIP: SignoffLine = {
	title: "Closing the app.",
	detail: "I'll see myself out.",
};
export const SIGNOFF_SCHEDULED: SignoffLine = {
	title: "Closing Rogue Agent.",
	detail: "Scheduled runs won't start while it's closed.",
};

export function pickSignoffLine({
	scheduleActive,
	quipShownToday,
	characterLines = true,
}: {
	/** null when the schedule list has not loaded: never quip then. */
	scheduleActive: boolean | null;
	quipShownToday: boolean;
	characterLines?: boolean;
}): SignoffLine {
	if (scheduleActive === true) return SIGNOFF_SCHEDULED;
	if (scheduleActive === null || quipShownToday || !characterLines) {
		return SIGNOFF_PLAIN;
	}
	return SIGNOFF_QUIP;
}

/** True when any saved schedule is switched on. */
export function anyScheduleEnabled(response: unknown): boolean {
	if (!response || typeof response !== "object") return false;
	const schedules = (response as { schedules?: unknown }).schedules;
	return (
		Array.isArray(schedules) &&
		schedules.some(
			(schedule) =>
				Boolean(schedule) &&
				typeof schedule === "object" &&
				(schedule as { enabled?: unknown }).enabled === true,
		)
	);
}

function finishQuit(): void {
	void desktopClient.invoke("quit_app").catch(() => {
		// The native side quits on its own timer if this call fails.
	});
}

/**
 * Sign-off on quit: the operative tips his hat and walks off over about 3.4 s
 * on the dark stage, then the app quits. Tied to the real quit event, never a
 * timer of its own; the native side also quits after a hard cap. Under reduced
 * motion there is no animation and the quit is immediate.
 */
export function SignoffOverlay() {
	const reducedMotion = useReducedMotion();
	const [leaving, setLeaving] = useState(false);
	const [line, setLine] = useState<SignoffLine>(SIGNOFF_PLAIN);
	// Whether a schedule is on, read ahead of time (on mount and whenever the
	// window gets focus) so the quit itself never waits on it.
	const scheduleActive = useRef<boolean | null>(null);
	useEffect(() => {
		if (!isTauriAvailable()) return;
		let disposed = false;
		const refresh = () => {
			void desktopClient
				.invoke("list_routine_schedules")
				.then((response: unknown) => {
					if (!disposed) scheduleActive.current = anyScheduleEnabled(response);
				})
				.catch(() => {
					// Unknown: the sign-off stays plain.
				});
		};
		refresh();
		window.addEventListener("focus", refresh);
		return () => {
			disposed = true;
			window.removeEventListener("focus", refresh);
		};
	}, []);

	useEffect(() => {
		if (!isTauriAvailable()) return;
		let disposed = false;
		let unlisten: (() => void) | undefined;
		void import("@tauri-apps/api/event")
			.then(async ({ listen }) => {
				const stop = await listen<void>(SIGNOFF_EVENT, () => {
					// A hidden window never plays the walk-off (animations pause).
					if (reducedMotion || document.hidden) finishQuit();
					else {
						const today = localDay(Date.now());
						const next = pickSignoffLine({
							scheduleActive: scheduleActive.current,
							quipShownToday: readPacing().signoffDay === today,
							characterLines: readCharacterLines(),
						});
						if (next === SIGNOFF_QUIP) {
							updatePacing((state: PacingState) => ({ ...state, signoffDay: today }));
						}
						setLine(next);
						setLeaving(true);
					}
				});
				if (disposed) stop();
				else unlisten = stop;
			})
			.catch(() => {
				// No native event bridge in the browser-only shell.
			});
		return () => {
			disposed = true;
			unlisten?.();
		};
	}, [reducedMotion]);

	// Hard cap: the figure's own end event normally quits at about 3.4 s; this
	// fallback fires first only if that event never arrives.
	useEffect(() => {
		if (!leaving) return;
		const timer = window.setTimeout(finishQuit, 3600);
		return () => window.clearTimeout(timer);
	}, [leaving]);

	if (!leaving) return null;
	return (
		<div
			className="fixed inset-0 z-[100000] flex flex-col items-center justify-center gap-4"
			data-testid="signoff-overlay"
			style={{ background: "var(--ra-stage-bg)" }}
		>
			<RogueFigure
				figure="signoff"
				leaving
				onLeft={finishQuit}
				size={240}
			/>
			<p
				className="text-sm"
				style={{ color: "var(--ra-stage-copy)", opacity: 0.8 }}
			>
				{line.title}
			</p>
			{line.detail ? (
				<p
					aria-hidden={line === SIGNOFF_QUIP ? "true" : undefined}
					className="text-xs"
					style={{ color: "var(--ra-stage-copy)", opacity: 0.6 }}
				>
					{line.detail}
				</p>
			) : null}
		</div>
	);
}
