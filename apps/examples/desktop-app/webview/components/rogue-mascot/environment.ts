"use client";

import { useSyncExternalStore } from "react";

/**
 * Shared, module-level subscriptions the mascot reads. One visibilitychange
 * listener and one reduced-motion query serve every mascot on screen; nothing
 * is created per render. The theme is not read: the same black art sits on
 * the pale Agent Stage in light and dark (DARK_MODE_ART_DIRECTION.md).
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
