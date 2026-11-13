"use client";

import { guardedStorage } from "./guarded-storage";
import { useSyncExternalStore } from "react";

/** Under this window width the Progress pane starts closed. */
export const PANE_MIN_WINDOW_PX = 1000;

const KEY = "ra.progressPane.open";
const listeners = new Set<() => void>();
/** Set when the person opens the pane on a narrow window; not remembered. */
let narrowOpen = false;

function isWide(): boolean {
	return window.innerWidth >= PANE_MIN_WINDOW_PX;
}

/** The person's own last choice, or null when they never made one. */
function storedChoice(): boolean | null {
	try {
		const value = guardedStorage.getItem(KEY);
		if (value === "1") return true;
		if (value === "0") return false;
	} catch {
		// Storage can be blocked; fall back to the width rule.
	}
	return null;
}

/**
 * On a narrow window the pane stays closed unless the person opens it there.
 * On a wide one the remembered choice wins; with none, it opens.
 */
export function paneOpenSnapshot(): boolean {
	if (typeof window === "undefined") return false;
	if (!isWide()) return narrowOpen;
	const choice = storedChoice();
	if (choice !== null) return choice;
	return true;
}

function notify() {
	for (const listener of listeners) listener();
}

export function setProgressPaneOpen(open: boolean): void {
	if (typeof window !== "undefined" && !isWide()) {
		// A narrow-window choice applies now but is not saved for wide windows.
		narrowOpen = open;
		notify();
		return;
	}
	narrowOpen = false;
	try {
		guardedStorage.setItem(KEY, open ? "1" : "0");
	} catch {
		// Not remembered this time; the change still applies for now.
	}
	notify();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	window.addEventListener("resize", listener);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("resize", listener);
	};
}

/** Whether the right-hand Progress pane is open, and a setter that remembers the choice. */
export function useProgressPaneOpen(): readonly [boolean, (open: boolean) => void] {
	const open = useSyncExternalStore(subscribe, paneOpenSnapshot, () => false);
	return [open, setProgressPaneOpen] as const;
}
