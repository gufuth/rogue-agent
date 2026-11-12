"use client";

import { guardedStorage } from "./guarded-storage";
import { useSyncExternalStore } from "react";

/** Under this window width the Progress pane starts closed. */
export const PANE_MIN_WINDOW_PX = 900;

const KEY = "ra.progressPane.open";
const listeners = new Set<() => void>();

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

/** Remembered choice wins; with none, open on a wide window and closed on a narrow one. */
export function paneOpenSnapshot(): boolean {
	if (typeof window === "undefined") return false;
	const choice = storedChoice();
	if (choice !== null) return choice;
	return window.innerWidth >= PANE_MIN_WINDOW_PX;
}

function notify() {
	for (const listener of listeners) listener();
}

export function setProgressPaneOpen(open: boolean): void {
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
