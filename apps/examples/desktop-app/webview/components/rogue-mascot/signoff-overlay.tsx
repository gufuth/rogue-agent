"use client";

import { useEffect, useState } from "react";
import { desktopClient, isTauriAvailable } from "@/lib/desktop-client";
import { useReducedMotion } from "./environment";
import { RogueFigure } from "./rogue-figure";

/** Sent by the native close handler when a plain quit starts. */
export const SIGNOFF_EVENT = "rogue-signoff";

/** S17-02, S17-04, S17-06: one is picked at random for each quit. */
export const SIGNOFF_LINES = [
	{ title: "I'll see myself out.", detail: "Closing the app." },
	{ title: "End of shift.", detail: "Closing up." },
	{ title: "I'm out.", detail: "Until there's more work." },
] as const;

export function pickSignoffLine(random: () => number = Math.random) {
	const index = Math.min(
		SIGNOFF_LINES.length - 1,
		Math.floor(random() * SIGNOFF_LINES.length),
	);
	return SIGNOFF_LINES[index];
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
	const [line, setLine] = useState<(typeof SIGNOFF_LINES)[number]>(
		SIGNOFF_LINES[0],
	);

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
						setLine(pickSignoffLine());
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
			<p
				className="text-xs"
				style={{ color: "var(--ra-stage-copy)", opacity: 0.6 }}
			>
				{line.detail}
			</p>
		</div>
	);
}
