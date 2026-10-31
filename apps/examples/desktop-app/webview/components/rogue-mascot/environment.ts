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

const ANIMATE_KEY = "rogue.animateMascot";
const ANIMATE_EVENT = "rogue-animate-mascot-change";

/** The saved "Animate mascot" choice; on unless the user turned it off. */
export function readAnimateMascot(): boolean {
	try {
		return window.localStorage.getItem(ANIMATE_KEY) !== "off";
	} catch {
		return true;
	}
}

export function writeAnimateMascot(animate: boolean): void {
	try {
		window.localStorage.setItem(ANIMATE_KEY, animate ? "on" : "off");
	} catch {
		// Storage can be blocked; the choice then lasts until reload.
	}
	window.dispatchEvent(new Event(ANIMATE_EVENT));
}

function subscribeAnimate(listener: () => void): () => void {
	if (typeof window === "undefined") return () => undefined;
	window.addEventListener(ANIMATE_EVENT, listener);
	window.addEventListener("storage", listener);
	return () => {
		window.removeEventListener(ANIMATE_EVENT, listener);
		window.removeEventListener("storage", listener);
	};
}

/** The user's own pause switch (WCAG 2.2.2) for the looping mascot motion. */
export function useAnimateMascot(): boolean {
	return useSyncExternalStore(subscribeAnimate, readAnimateMascot, () => true);
}

/**
 * True when motion should not play: the system asks for reduced motion, or the
 * user turned "Animate mascot" off. Without matchMedia (tests, old hosts)
 * the safe answer is "reduce": the state art carries meaning on its own.
 */
export function useReducedMotion(): boolean {
	const animate = useAnimateMascot();
	const systemReduced = useSyncExternalStore(
		subscribeReducedMotion,
		() => reducedMotionList()?.matches ?? true,
		() => true,
	);
	return systemReduced || !animate;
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
