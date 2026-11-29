"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Shared, module-level subscriptions the mascot reads. One visibilitychange
 * listener and one reduced-motion query serve every mascot on screen; nothing
 * is created per render. The theme is not read: the same black art sits on
 * the dark Agent Stage in light and dark (brand/mascot/DARK_SET.md).
 */

/**
 * WebView2 keeps the page "visible" and focused when the window is minimized
 * (measured on Build 56: IsIconic true, document.hidden false), so the native
 * window state is read from Tauri and treated like a hidden document.
 */
let minimized = false;
const minimizedListeners = new Set<() => void>();
let minimizedWatching = false;
let unlistenResized: (() => void) | null = null;

function setMinimized(next: boolean): void {
	if (next === minimized) return;
	minimized = next;
	for (const listener of minimizedListeners) listener();
}

function watchMinimized(): void {
	if (minimizedWatching || typeof window === "undefined") return;
	if (!("__TAURI_INTERNALS__" in window)) return;
	minimizedWatching = true;
	void import("@tauri-apps/api/window")
		.then(async ({ getCurrentWindow }) => {
			const current = getCurrentWindow();
			const sync = () => {
				void current.isMinimized().then(setMinimized, () => undefined);
			};
			sync();
			unlistenResized?.();
			unlistenResized = await current.onResized(sync);
		})
		.catch(() => {
			minimizedWatching = false;
		});
}

function subscribeVisibility(listener: () => void): () => void {
	if (typeof document === "undefined") return () => undefined;
	watchMinimized();
	minimizedListeners.add(listener);
	document.addEventListener("visibilitychange", listener);
	return () => {
		minimizedListeners.delete(listener);
		document.removeEventListener("visibilitychange", listener);
	};
}

/** True while the window is hidden or minimized; loops pause then. */
export function useDocumentHidden(): boolean {
	return useSyncExternalStore(
		subscribeVisibility,
		() => (typeof document !== "undefined" && document.hidden) || minimized,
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

const CHARACTER_KEY = "rogue.characterLines";
const CHARACTER_EVENT = "rogue-character-lines-change";

// The last choice made in this page. Used when storage refused the write, so a
// blocked setItem followed by a working getItem cannot snap the switch back.
let characterLinesMemory: boolean | null = null;
let characterLinesStorageBroken = false;

/** The saved "Occasional character lines" choice; on unless turned off. */
export function readCharacterLines(): boolean {
	if (characterLinesStorageBroken && characterLinesMemory !== null) {
		return characterLinesMemory;
	}
	try {
		return window.localStorage.getItem(CHARACTER_KEY) !== "off";
	} catch {
		return characterLinesMemory ?? true;
	}
}

export function writeCharacterLines(on: boolean): void {
	characterLinesMemory = on;
	try {
		window.localStorage.setItem(CHARACTER_KEY, on ? "on" : "off");
		characterLinesStorageBroken = false;
	} catch {
		// Storage can be blocked; the choice then lasts until reload.
		characterLinesStorageBroken = true;
	}
	window.dispatchEvent(new Event(CHARACTER_EVENT));
}

/** Test helper: forget the in-memory choice. */
export function resetCharacterLinesForTests(): void {
	characterLinesMemory = null;
	characterLinesStorageBroken = false;
}

function subscribeCharacter(listener: () => void): () => void {
	if (typeof window === "undefined") return () => undefined;
	window.addEventListener(CHARACTER_EVENT, listener);
	window.addEventListener("storage", listener);
	return () => {
		window.removeEventListener(CHARACTER_EVENT, listener);
		window.removeEventListener("storage", listener);
	};
}

/** Whether the status strip may show its secondary character line. */
export function useCharacterLines(): boolean {
	return useSyncExternalStore(
		subscribeCharacter,
		readCharacterLines,
		() => true,
	);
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
		minimized ||
		(typeof document !== "undefined" &&
			(document.hidden || !document.hasFocus()))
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
			if (minimized || (typeof document !== "undefined" && document.hidden)) {
				setAway(true);
			} else if (attentionSnapshot()) {
				timer = window.setTimeout(() => setAway(true), AWAY_AFTER_BLUR_MS);
			} else {
				setAway(false);
			}
		};
		sync();
		watchMinimized();
		minimizedListeners.add(sync);
		window.addEventListener("focus", sync);
		window.addEventListener("blur", sync);
		document.addEventListener("visibilitychange", sync);
		return () => {
			clear();
			minimizedListeners.delete(sync);
			window.removeEventListener("focus", sync);
			window.removeEventListener("blur", sync);
			document.removeEventListener("visibilitychange", sync);
		};
	}, []);
	return away;
}
