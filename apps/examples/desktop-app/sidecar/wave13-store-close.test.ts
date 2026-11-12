import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRuntimeBinding } from "./types";

const counts = vi.hoisted(() => ({ opened: 0, closed: 0, failGet: false }));

vi.mock("@cline/core", async () => {
	const actual =
		await vi.importActual<typeof import("@cline/core")>("@cline/core");
	return {
		...actual,
		SqliteSessionStore: class {
			constructor() {
				counts.opened += 1;
			}
			get() {
				if (counts.failGet) throw new Error("read failed");
				return undefined;
			}
			list() {
				return [];
			}
			delete() {
				return false;
			}
			run() {}
			close() {
				counts.closed += 1;
			}
		},
	};
});

function remoteBinding(
	manager: Record<string, unknown>,
): SessionRuntimeBinding {
	return {
		environmentId: "remote-1",
		kind: "ssh",
		workspaceRoot: "/w",
		sessionManager: manager as unknown as SessionRuntimeBinding["sessionManager"],
		hubClient: { dispose: vi.fn(async () => undefined) } as never,
		unsubscribeSessionEvents: vi.fn(),
	} as SessionRuntimeBinding;
}

describe("wave 13, item 23d: command paths close the session database", () => {
	beforeEach(() => {
		counts.opened = 0;
		counts.closed = 0;
		counts.failGet = false;
	});

	it("lists sessions and closes the store", async () => {
		const { handleCommand } = await import("./commands");
		const { createSidecarContext } = await import("./context");
		const ctx = createSidecarContext("/local/project");
		await handleCommand(ctx, "list_cli_sessions", { limit: 5 });
		expect(counts.opened).toBeGreaterThan(0);
		expect(counts.closed).toBe(counts.opened);
	});

	it("reads one session and closes the store", async () => {
		const { handleCommand } = await import("./commands");
		const { createSidecarContext } = await import("./context");
		const ctx = createSidecarContext("/local/project");
		await handleCommand(ctx, "get_discovered_session", { sessionId: "abc" });
		expect(counts.opened).toBeGreaterThan(0);
		expect(counts.closed).toBe(counts.opened);
	});

	it("closes the store when the read throws", async () => {
		const { handleCommand } = await import("./commands");
		const { createSidecarContext } = await import("./context");
		const ctx = createSidecarContext("/local/project");
		counts.failGet = true;
		await handleCommand(ctx, "get_discovered_session", { sessionId: "abc" }).catch(
			() => undefined,
		);
		expect(counts.closed).toBe(counts.opened);
	});

	it("closes the store on the metadata update path, success and failure", async () => {
		const { handleCommand } = await import("./commands");
		const { createSidecarContext } = await import("./context");
		const ctx = createSidecarContext("/local/project");
		const manager = {
			get: vi.fn(async () => ({ metadata: {} })),
			update: vi.fn(async () => ({ updated: true })),
			dispose: vi.fn(async () => undefined),
		};
		ctx.runtimeBindings.set("remote-1", remoteBinding(manager));
		await handleCommand(ctx, "update_chat_session_metadata", {
			environmentId: "remote-1",
			sessionId: "s1",
			metadata: { pinned: true },
		});
		expect(counts.closed).toBe(counts.opened);
		manager.update.mockResolvedValueOnce({ updated: false });
		await handleCommand(ctx, "update_chat_session_metadata", {
			environmentId: "remote-1",
			sessionId: "s1",
			metadata: { pinned: true },
		}).catch(() => undefined);
		expect(counts.opened).toBe(2);
		expect(counts.closed).toBe(2);
	});

	it("closes the store on the remote delete early return", async () => {
		const { handleCommand } = await import("./commands");
		const { createSidecarContext } = await import("./context");
		const ctx = createSidecarContext("/local/project");
		const manager = {
			delete: vi.fn(async () => true),
			dispose: vi.fn(async () => undefined),
		};
		ctx.runtimeBindings.set("remote-1", remoteBinding(manager));
		await expect(
			handleCommand(ctx, "delete_chat_session", {
				environmentId: "remote-1",
				sessionId: "s1",
			}),
		).resolves.toBe(true);
		expect(counts.opened).toBe(1);
		expect(counts.closed).toBe(1);
	});

	it("closes the store on a failed local delete", async () => {
		const { handleCommand } = await import("./commands");
		const { createSidecarContext } = await import("./context");
		const ctx = createSidecarContext("/local/project");
		await handleCommand(ctx, "delete_chat_session", {
			sessionId: "no-such-session",
		}).catch(() => undefined);
		expect(counts.closed).toBe(counts.opened);
	});
});
