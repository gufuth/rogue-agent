"use client";

import { type AppZoomAction, isAppZoomAction } from "@/lib/app-font-size";
import { desktopClient, isTauriAvailable } from "@/lib/desktop-client";

export const DESKTOP_ACTION_PENDING_EVENT = "desktop-action-pending";
export const MINIMIZE_TO_TRAY_STORAGE_KEY = "rogue.minimizeToTray";
const TRAY_STATUS_REFRESH_INTERVAL_MS = 5_000;

export function readMinimizeToTray(): boolean {
	if (typeof window === "undefined") {
		return false;
	}
	try {
		return window.localStorage.getItem(MINIMIZE_TO_TRAY_STORAGE_KEY) === "true";
	} catch {
		return false;
	}
}

export async function setMinimizeToTray(enabled: boolean): Promise<void> {
	if (typeof window !== "undefined") {
		try {
			window.localStorage.setItem(
				MINIMIZE_TO_TRAY_STORAGE_KEY,
				enabled ? "true" : "false",
			);
		} catch {
			// Best-effort preference persistence.
		}
	}
	if (!isTauriAvailable()) {
		return;
	}
	try {
		await desktopClient.invoke("set_minimize_to_tray", { enabled });
	} catch {
		// Best-effort native sync.
	}
}

export type DesktopAction =
	| { type: "new-session" }
	| { type: "open-settings" }
	| { type: "export-diagnostics" }
	| { type: "check-for-updates" }
	| { type: AppZoomAction }
	| { type: "open-session"; sessionId: string }
	| {
			type: "approve-tool";
			sessionId: string;
			requestId: string;
			environmentId: string;
	  };

type ProcessContext = {
	runningSessionCount?: unknown;
	hub?: {
		status?: unknown;
	};
};

function isDesktopAction(value: unknown): value is DesktopAction {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}
	const action = value as {
		type?: unknown;
		sessionId?: unknown;
		requestId?: unknown;
	};
	if (
		action.type === "new-session" ||
		action.type === "open-settings" ||
		action.type === "export-diagnostics" ||
		action.type === "check-for-updates" ||
		isAppZoomAction(action.type)
	) {
		return true;
	}
	if (action.type === "approve-tool") {
		return (
			typeof action.sessionId === "string" &&
			action.sessionId.trim().length > 0 &&
			typeof action.requestId === "string" &&
			action.requestId.trim().length > 0
		);
	}
	return (
		action.type === "open-session" &&
		typeof action.sessionId === "string" &&
		action.sessionId.trim().length > 0
	);
}

export function subscribeToDesktopActions(
	onAction: (action: DesktopAction) => void,
): () => void {
	if (!isTauriAvailable()) {
		return () => {};
	}

	let disposed = false;
	let unlisten: (() => void) | undefined;
	let draining = false;
	let drainRequested = false;

	const drainPendingActions = async () => {
		if (disposed) {
			return;
		}
		if (draining) {
			drainRequested = true;
			return;
		}

		draining = true;
		try {
			do {
				drainRequested = false;
				const pending = await desktopClient.invoke<unknown>(
					"drain_desktop_actions",
				);
				if (!Array.isArray(pending)) {
					continue;
				}
				for (const action of pending) {
					if (isDesktopAction(action)) {
						onAction(action);
					}
				}
			} while (drainRequested && !disposed);
		} catch {
			// The native queue retains actions when the drain command fails.
		} finally {
			draining = false;
			if (drainRequested && !disposed) {
				void drainPendingActions();
			}
		}
	};

	void import("@tauri-apps/api/event")
		.then(async ({ listen }) => {
			const stopListening = await listen<void>(
				DESKTOP_ACTION_PENDING_EVENT,
				() => void drainPendingActions(),
			);
			if (disposed) {
				stopListening();
				return;
			}
			unlisten = stopListening;
			// Actions selected before listener registration remain in the native
			// queue, so this initial drain closes the startup delivery gap.
			await drainPendingActions();
		})
		.catch(() => {
			// The browser-only development shell has no native event bridge.
		});

	return () => {
		disposed = true;
		unlisten?.();
	};
}

let pendingApprovals = 0;
const pendingApprovalsBySession = new Map<string, number>();
let refreshTrayNow: (() => void) | null = null;

function effectivePendingApprovals(): number {
	if (pendingApprovalsBySession.size === 0) {
		return pendingApprovals;
	}
	let total = 0;
	for (const count of pendingApprovalsBySession.values()) {
		total += count;
	}
	return Math.max(total, pendingApprovals);
}

/** Tool approvals waiting in the open session; pushed when the count changes. */
export function setTrayPendingApprovals(count: number): void {
	const next = Math.max(0, Math.floor(count));
	if (next === pendingApprovals) {
		return;
	}
	pendingApprovals = next;
	refreshTrayNow?.();
}

async function refreshDesktopTrayStatus(): Promise<void> {
	let context: ProcessContext;
	try {
		context = await desktopClient.invoke<ProcessContext>("get_process_context");
	} catch {
		// Preserve the last known status during transient sidecar reconnects.
		return;
	}
	if (!context || typeof context !== "object") {
		return;
	}

	let runningSessions = 0;
	if (
		typeof context.runningSessionCount === "number" &&
		Number.isFinite(context.runningSessionCount)
	) {
		runningSessions = Math.max(0, Math.floor(context.runningSessionCount));
	}

	try {
		await desktopClient.invoke("set_tray_status", {
			hubHealthy: context.hub?.status === "connected",
			runningSessions,
			pendingApprovals: effectivePendingApprovals(),
		});
	} catch {
		// Tray status is best-effort and unavailable in the browser-only shell.
	}
}

export function watchDesktopTrayStatus(): () => void {
	if (!isTauriAvailable()) {
		return () => {};
	}

	let stopped = false;
	let refreshing = false;
	const refresh = async () => {
		if (stopped || refreshing) {
			return;
		}
		refreshing = true;
		try {
			await refreshDesktopTrayStatus();
		} finally {
			refreshing = false;
		}
	};

	refreshTrayNow = () => void refresh();
	void setMinimizeToTray(readMinimizeToTray());
	void refresh();
	const unsubscribeStatus = desktopClient.subscribe(
		"chat_session_status",
		() => void refresh(),
	);
	const unsubscribeApprovalState = desktopClient.subscribe(
		"tool_approval_state",
		(payload) => {
			if (!payload || typeof payload !== "object") return;
			const record = payload as {
				sessionId?: unknown;
				environmentId?: unknown;
				items?: unknown;
			};
			const sessionId =
				typeof record.sessionId === "string" ? record.sessionId.trim() : "";
			if (!sessionId) return;
			const envId =
				typeof record.environmentId === "string"
					? record.environmentId.trim()
					: "local";
			const key = `${envId}:${sessionId}`;
			const count = Array.isArray(record.items) ? record.items.length : 0;
			if (count > 0) {
				pendingApprovalsBySession.set(key, count);
			} else {
				pendingApprovalsBySession.delete(key);
			}
			void refresh();
		},
	);
	const unsubscribeEnded = desktopClient.subscribe(
		"chat_session_ended",
		(payload) => {
			if (payload && typeof payload === "object") {
				const record = payload as {
					sessionId?: unknown;
					environmentId?: unknown;
				};
				const sessionId =
					typeof record.sessionId === "string" ? record.sessionId.trim() : "";
				if (sessionId) {
					const envId =
						typeof record.environmentId === "string"
							? record.environmentId.trim()
							: "local";
					pendingApprovalsBySession.delete(`${envId}:${sessionId}`);
				}
			}
			void refresh();
		},
	);
	const unsubscribeChatEvents = desktopClient.subscribe(
		"chat_event",
		(payload) => {
			if (
				payload &&
				typeof payload === "object" &&
				(payload as { stream?: unknown }).stream === "chat_done"
			) {
				void refresh();
			}
		},
	);
	const interval = window.setInterval(
		() => void refresh(),
		TRAY_STATUS_REFRESH_INTERVAL_MS,
	);

	return () => {
		stopped = true;
		refreshTrayNow = null;
		pendingApprovalsBySession.clear();
		unsubscribeStatus();
		unsubscribeApprovalState();
		unsubscribeEnded();
		unsubscribeChatEvents();
		window.clearInterval(interval);
	};
}
