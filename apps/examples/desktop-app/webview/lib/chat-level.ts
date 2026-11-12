"use client";

import { guardedStorage } from "./guarded-storage";
import { useSyncExternalStore } from "react";

/**
 * How much the chat says. Quiet is the default: the agent's few spoken lines
 * and the pane. Normal adds the folded step rows. Everything adds every row
 * and every thought. Errors, warnings and approval questions are shown in full
 * at every level.
 */
export type ChatLevel = "quiet" | "normal" | "everything";

export const CHAT_LEVELS: readonly { id: ChatLevel; label: string; hint: string }[] = [
	{
		id: "quiet",
		label: "Quiet",
		hint: "Only what the agent says, plus the progress pane. Problems and questions still show in full.",
	},
	{
		id: "normal",
		label: "Normal",
		hint: "Adds the steps it took, folded into short lines.",
	},
	{
		id: "everything",
		label: "Everything",
		hint: "Every step and every thought, nothing folded.",
	},
];

const KEY = "ra.chatLevel";
const listeners = new Set<() => void>();

export function chatLevelSnapshot(): ChatLevel {
	if (typeof window === "undefined") return "quiet";
	try {
		const value = guardedStorage.getItem(KEY);
		if (value === "quiet" || value === "normal" || value === "everything") return value;
	} catch {
		// Storage can be blocked; Quiet is the default.
	}
	return "quiet";
}

export function setChatLevel(level: ChatLevel): void {
	try {
		guardedStorage.setItem(KEY, level);
	} catch {
		// Not remembered this time; the change still applies for now.
	}
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useChatLevel(): readonly [ChatLevel, (level: ChatLevel) => void] {
	const level = useSyncExternalStore(subscribe, chatLevelSnapshot, () => "quiet" as ChatLevel);
	return [level, setChatLevel] as const;
}
