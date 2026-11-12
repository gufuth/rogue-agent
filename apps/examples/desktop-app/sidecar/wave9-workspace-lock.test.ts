import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withWorkspaceRestoreLock } from "./chat-session";
import { handleCommand } from "./commands";
import type { SidecarContext } from "./types";

let root = "";
let real = "";

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-lock-"));
	real = join(root, "Project");
	mkdirSync(real);
});
afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function makeCtx(extra: Record<string, unknown> = {}): SidecarContext {
	return {
		liveSessions: new Map(),
		runtimeBindings: new Map(),
		sessionEnvironmentIds: new Map(),
		wsClients: new Set(),
		restoringWorkspacePaths: new Set<string>(),
		logger: { log: vi.fn(), error: vi.fn(), debug: vi.fn() },
		...extra,
	} as unknown as SidecarContext;
}

describe("wave 9, item 4: one workspace lock, one way to name a folder", () => {
	it.skipIf(process.platform !== "win32")(
		"the same folder spelled with different letter case is the same lock",
		async () => {
			const ctx = makeCtx();
			await withWorkspaceRestoreLock(ctx, real, async () => {
				await expect(
					withWorkspaceRestoreLock(ctx, real.toUpperCase(), async () => "second"),
				).rejects.toThrow(/restor|busy|in progress|already/i);
			});
		},
	);

	it("a junction or link to the folder is the same lock", async () => {
		const link = join(root, "link-to-project");
		try {
			symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
		} catch {
			return; // this machine cannot make links; nothing to prove here
		}
		const ctx = makeCtx();
		await withWorkspaceRestoreLock(ctx, real, async () => {
			await expect(
				withWorkspaceRestoreLock(ctx, link, async () => "second"),
			).rejects.toThrow(/restor|busy|in progress|already/i);
		});
	});

	it("undoing one edit waits behind a restore that is running on the same folder", async () => {
		const ctx = makeCtx({
			liveSessions: new Map([["sess-1", { config: { cwd: real }, busy: false, status: "idle" }]]),
		});
		await withWorkspaceRestoreLock(ctx, real, async () => {
			await expect(
				handleCommand(ctx, "file_change_revert", {
					sessionId: "sess-1",
					changeId: "abc",
				}),
			).rejects.toThrow(/restor|busy|in progress|already/i);
		});
	});

	it("undo-all is held back the same way", async () => {
		const ctx = makeCtx({
			liveSessions: new Map([["sess-1", { config: { cwd: real }, busy: false, status: "idle" }]]),
		});
		await withWorkspaceRestoreLock(ctx, real, async () => {
			await expect(
				handleCommand(ctx, "file_changes_revert_all", { sessionId: "sess-1" }),
			).rejects.toThrow(/restor|busy|in progress|already/i);
		});
	});
});
