"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Shared, module-level subscriptions the mascot reads. One visibilitychange
 * listener and one reduced-motion query serve every mascot on screen; nothing
 * is created per render. The theme is not read: the same black art sits on
 * the dark Agent Stage in light and dark (brand/mascot/DARK_SET.md).
 */

function subscribeVisibility(listener: () => void): () => void {
	if (typeof document === "undefined") return () => undefined;
	document.addEventListener("visibilitychange", listener);
	return () => document.removeEventListener("visibilitychange", listener);
}

/** True while the window is hidden or minimized; loops pause then. */
export function useDocumentHidden(): boolean {
	return useSyncExternalStore(
		subscribeVisibility,
		() => typeof document !== "undefined" && document.hidden,
		() => false,
	);
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function reducedMotionList(): MediaQueryList | null {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function")
		return null;
	return window.matchMedia(REDUCED_MOTION_QUERY);
}

function subscribeReducedMotion(listener: () => void): () => void {
	const list = reducedMotionList();
	// Partial hosts and test stubs may expose a list without listeners.
	if (!list || typeof list.addEventListener !== "function") {
		return () => undefined;
	}
	list.addEventListener("change", listener);
	return () => list.removeEventListener("change", listener);
}

/**
 * True when motion should not play. Without matchMedia (tests, old hosts)
 * the safe answer is "reduce": the state art carries meaning on its own.
 */
export function useReducedMotion(): boolean {
	return useSyncExternalStore(
		subscribeReducedMotion,
		() => reducedMotionList()?.matches ?? true,
		() => true,
	);
}

/** Continuous blur this long before the figure counts the user as away. */
export const AWAY_AFTER_BLUR_MS = 8000;

/** True when the window is hidden or has lost focus. */
function attentionSnapshot(): boolean {
	return (
		typeof document !== "undefined" &&
		(document.hidden || !document.hasFocus())
	);
}

/**
 * True once the user has not been looking at the window for a while: it is
 * hidden or minimized right away, or another window has held focus for 8 s of
 * continuous blur (a quick alt-tab never flips it). Real window state; the one
 * timer here only debounces the blur.
 */
export function useUserAway(): boolean {
	const [away, setAway] = useState(false);
	useEffect(() => {
		if (typeof window === "undefined") return;
		let timer: number | undefined;
		const clear = () => {
			if (timer !== undefined) window.clearTimeout(timer);
			timer = undefined;
		};
		const sync = () => {
			clear();
			if (typeof document !== "undefined" && document.hidden) {
				setAway(true);
			} else if (attentionSnapshot()) {
				timer = window.setTimeout(() => setAway(true), AWAY_AFTER_BLUR_MS);
			} else {
				setAway(false);
			}
		};
		sync();
		window.addEventListener("focus", sync);
		window.addEventListener("blur", sync);
		document.addEventListener("visibilitychange", sync);
		return () => {
			clear();
			window.removeEventListener("focus", sync);
			window.removeEventListener("blur", sync);
			document.removeEventListener("visibilitychange", sync);
		};
	}, []);
	return away;
}
