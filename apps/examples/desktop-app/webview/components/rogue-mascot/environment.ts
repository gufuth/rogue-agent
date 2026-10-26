"use client";

import { useSyncExternalStore } from "react";
import type { MascotTheme } from "@/lib/rogue-mascot-state";

/**
 * Shared, module-level subscriptions the mascot reads. One MutationObserver
 * and one visibilitychange listener serve every mascot on screen; nothing is
 * created per render.
 */

/**
 * The app's resolved theme. lib/theme.ts applyHubTheme() toggles `dark` on
 * <html> for both the Settings override and the system-theme watcher, and
 * Tailwind paints from that class, so it is the single source of truth.
 */
export function readResolvedTheme(): MascotTheme {
	if (typeof document === "undefined") return "dark";
	return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

function subscribeTheme(listener: () => void): () => void {
	themeListeners.add(listener);
	if (!themeObserver && typeof MutationObserver !== "undefined") {
		themeObserver = new MutationObserver(() => {
			for (const notify of themeListeners) notify();
		});
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class", "data-cline-hub-theme"],
		});
	}
	return () => {
		themeListeners.delete(listener);
		if (themeListeners.size === 0 && themeObserver) {
			themeObserver.disconnect();
			themeObserver = null;
		}
	};
}

/** Server snapshot matches layout.tsx, which renders <html class="dark">. */
export function useResolvedTheme(): MascotTheme {
	return useSyncExternalStore(subscribeTheme, readResolvedTheme, () => "dark");
}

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
