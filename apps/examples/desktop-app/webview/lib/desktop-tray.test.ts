// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

type MenuEventHandler = (event: { payload: unknown }) => void;

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	isTauriAvailable: false,
	listen: vi.fn(),
	subscribe: vi.fn(),
	unlisten: vi.fn(),
}));

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: mocks.invoke, subscribe: mocks.subscribe },
	isTauriAvailable: () => mocks.isTauriAvailable,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: mocks.listen,
}));

async function importFresh() {
	vi.resetModules();
	return await import("./desktop-tray");
}

beforeEach(() => {
	mocks.isTauriAvailable = false;
	mocks.invoke.mockReset();
	mocks.listen.mockReset();
	mocks.subscribe.mockReset().mockReturnValue(() => {});
	mocks.unlisten.mockReset();
});

describe("desktop tray", () => {
	it("does not subscribe outside the Tauri shell", async () => {
		const { subscribeToDesktopActions } = await importFresh();

		subscribeToDesktopActions(vi.fn());

		expect(mocks.listen).not.toHaveBeenCalled();
	});

	it("passes approve-tool actions from the toast and drops incomplete ones", async () => {
		mocks.isTauriAvailable = true;
		const pendingBatches: unknown[][] = [
			[
				{
					type: "approve-tool",
					sessionId: "s1",
					requestId: "r1",
					environmentId: "e1",
				},
				{ type: "approve-tool", sessionId: "s1" },
			],
		];
		mocks.listen.mockImplementation(async () => mocks.unlisten);
		mocks.invoke.mockImplementation(async (command: string) =>
			command === "drain_desktop_actions" ? (pendingBatches.shift() ?? []) : undefined,
		);
		const onAction = vi.fn();
		const { subscribeToDesktopActions } = await importFresh();
		subscribeToDesktopActions(onAction);
		await vi.waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
		expect(onAction).toHaveBeenCalledWith({
			type: "approve-tool",
			sessionId: "s1",
			requestId: "r1",
			environmentId: "e1",
		});
	});

	it("drains startup actions after registering the native listener", async () => {
		mocks.isTauriAvailable = true;
		let eventHandler: MenuEventHandler | undefined;
		const pendingBatches: unknown[][] = [
			[{ type: "new-session" }, { type: "unexpected" }],
			[
				{ type: "open-session", sessionId: "session-1" },
				{ type: "open-settings" },
				{ type: "check-for-updates" },
				{ type: "export-diagnostics" },
				{ type: "zoom-in" },
				{ type: "zoom-out" },
				{ type: "zoom-reset" },
			],
		];
		mocks.listen.mockImplementation(
			async (_eventName: string, handler: MenuEventHandler) => {
				eventHandler = handler;
				return mocks.unlisten;
			},
		);
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === "drain_desktop_actions") {
				return pendingBatches.shift() ?? [];
			}
			return undefined;
		});
		const onAction = vi.fn();
		const { DESKTOP_ACTION_PENDING_EVENT, subscribeToDesktopActions } =
			await importFresh();

		const unsubscribe = subscribeToDesktopActions(onAction);
		await vi.waitFor(() =>
			expect(mocks.listen).toHaveBeenCalledWith(
				DESKTOP_ACTION_PENDING_EVENT,
				expect.any(Function),
			),
		);
		await vi.waitFor(() =>
			expect(onAction.mock.calls).toEqual([[{ type: "new-session" }]]),
		);

		eventHandler?.({ payload: undefined });

		await vi.waitFor(() =>
			expect(onAction.mock.calls).toEqual([
				[{ type: "new-session" }],
				[{ type: "open-session", sessionId: "session-1" }],
				[{ type: "open-settings" }],
				[{ type: "check-for-updates" }],
				[{ type: "export-diagnostics" }],
				[{ type: "zoom-in" }],
				[{ type: "zoom-out" }],
				[{ type: "zoom-reset" }],
			]),
		);
		unsubscribe();
		expect(mocks.unlisten).toHaveBeenCalledOnce();
	});

	it("refreshes the native menu with Hub health and session count", async () => {
		mocks.isTauriAvailable = true;
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === "get_process_context") {
				return {
					hub: { status: "connected" },
					runningSessionCount: 2,
				};
			}
			return undefined;
		});
		const { watchDesktopTrayStatus } = await importFresh();

		const stopWatching = watchDesktopTrayStatus();

		await vi.waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith("set_tray_status", {
				hubHealthy: true,
				runningSessions: 2,
				pendingApprovals: 0,
			}),
		);
		stopWatching();
	});

	it("preserves the tray status when process context is unavailable", async () => {
		mocks.isTauriAvailable = true;
		mocks.invoke.mockRejectedValueOnce(new Error("sidecar unavailable"));
		const { watchDesktopTrayStatus } = await importFresh();

		const stopWatching = watchDesktopTrayStatus();

		await vi.waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith("get_process_context"),
		);
		expect(mocks.invoke).not.toHaveBeenCalledWith(
			"set_tray_status",
			expect.anything(),
		);
		stopWatching();
	});

	it("sends pending approvals to the tray when the count changes", async () => {
		mocks.isTauriAvailable = true;
		mocks.invoke.mockImplementation(async (command: string) =>
			command === "get_process_context"
				? { hub: { status: "connected" }, runningSessionCount: 0 }
				: undefined,
		);
		const { watchDesktopTrayStatus, setTrayPendingApprovals } =
			await importFresh();
		const stopWatching = watchDesktopTrayStatus();
		setTrayPendingApprovals(2);
		await vi.waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith("set_tray_status", {
				hubHealthy: true,
				runningSessions: 0,
				pendingApprovals: 2,
			}),
		);
		stopWatching();
	});

	it("persists minimizeToTray preference and syncs it to Tauri", async () => {
		window.localStorage.clear();
		mocks.isTauriAvailable = true;
		mocks.invoke.mockResolvedValue(undefined);
		const {
			MINIMIZE_TO_TRAY_STORAGE_KEY,
			readMinimizeToTray,
			setMinimizeToTray,
		} = await importFresh();
		expect(readMinimizeToTray()).toBe(false);
		await setMinimizeToTray(true);
		expect(window.localStorage.getItem(MINIMIZE_TO_TRAY_STORAGE_KEY)).toBe(
			"true",
		);
		expect(readMinimizeToTray()).toBe(true);
		expect(mocks.invoke).toHaveBeenCalledWith("set_minimize_to_tray", {
			enabled: true,
		});
		await setMinimizeToTray(false);
		expect(readMinimizeToTray()).toBe(false);
	});

	it("aggregates pending approvals across background sessions via tool_approval_state", async () => {
		mocks.isTauriAvailable = true;
		mocks.invoke.mockImplementation(async (command: string) =>
			command === "get_process_context"
				? { hub: { status: "connected" }, runningSessionCount: 1 }
				: undefined,
		);
		const handlers = new Map<string, (payload: unknown) => void>();
		mocks.subscribe.mockImplementation((event: string, fn: (payload: unknown) => void) => {
			handlers.set(event, fn);
			return () => {};
		});

		const { watchDesktopTrayStatus } = await importFresh();
		const stopWatching = watchDesktopTrayStatus();

		handlers.get("tool_approval_state")?.({
			sessionId: "sess-a",
			environmentId: "local",
			items: [{ requestId: "r1" }, { requestId: "r2" }],
		});
		handlers.get("tool_approval_state")?.({
			sessionId: "sess-b",
			environmentId: "local",
			items: [{ requestId: "r3" }],
		});

		await vi.waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith("set_tray_status", {
				hubHealthy: true,
				runningSessions: 1,
				pendingApprovals: 3,
			}),
		);

		handlers.get("chat_session_ended")?.({
			sessionId: "sess-a",
			environmentId: "local",
		});

		await vi.waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith("set_tray_status", {
				hubHealthy: true,
				runningSessions: 1,
				pendingApprovals: 1,
			}),
		);
		stopWatching();
	});
});
