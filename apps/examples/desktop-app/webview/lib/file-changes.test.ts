import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke: vi.fn() },
}));

import {
	canUndo,
	changeWarning,
	createFileChangesClient,
	describeRevert,
	describeRevertAll,
	displayPath,
	type FileChangeView,
	needsForceToUndo,
	statusLabel,
} from "./file-changes";

const base: FileChangeView = {
	id: "c1",
	seq: 0,
	sessionId: "s",
	tool: "editor",
	path: "C:\\proj\\src\\a.ts",
	op: "modify",
	beforeSize: 1,
	afterSize: 2,
	undoable: true,
	at: "2026-10-25T00:00:00.000Z",
	status: "applied",
	diskState: "matches_after",
};

describe("file change helpers", () => {
	it("a clean applied change can be undone with no warning", () => {
		expect(changeWarning(base)).toBeNull();
		expect(canUndo(base)).toBe(true);
		expect(needsForceToUndo(base)).toBe(false);
	});

	it("warns when the user edited the file after the agent", () => {
		const c = { ...base, diskState: "modified" as const };
		expect(changeWarning(c)).toMatch(/changed after the agent's edit/);
		expect(needsForceToUndo(c)).toBe(true);
		expect(canUndo(c)).toBe(true);
	});

	it("blocks undo while a later agent change to the file is active", () => {
		const c = { ...base, laterChangeId: "c2", diskState: "modified" as const };
		expect(canUndo(c)).toBe(false);
		expect(needsForceToUndo(c)).toBe(false);
		expect(changeWarning(c)).toMatch(/later agent change/);
	});

	it("labels interrupted operations honestly", () => {
		const c = {
			...base,
			status: "uncertain" as const,
			uncertainStep: "apply" as const,
			diskState: "matches_before" as const,
		};
		expect(statusLabel(c)).toBe("Interrupted, not confirmed");
		expect(changeWarning(c)).toMatch(/still holds the earlier version/);
		expect(
			statusLabel({ ...c, uncertainStep: "revert" }),
		).toBe("Undo interrupted");
	});

	it("explains a change without a snapshot", () => {
		const c = { ...base, undoable: false };
		expect(canUndo(c)).toBe(false);
		expect(changeWarning(c)).toMatch(/cannot be undone/);
	});

	it("inactive changes carry no warning", () => {
		expect(changeWarning({ ...base, status: "reverted", diskState: "modified" })).toBeNull();
	});

	it("describes revert outcomes in plain words", () => {
		expect(describeRevert({ result: "reverted" })).toEqual({
			ok: true,
			message: "Change undone.",
		});
		expect(describeRevert({ result: "reverted", forced: true }).message).toMatch(
			/recovery folder/,
		);
		expect(describeRevert({ result: "failed", error: "EBUSY" }).message).toMatch(
			/left as it was: EBUSY/,
		);
		expect(
			describeRevertAll({ result: "conflict", conflicts: [{ changeId: "x", path: "p", diskState: "modified" }] }).message,
		).toBe("1 file changed after the agent's edits. Nothing was undone.");
		expect(
			describeRevertAll({
				result: "done",
				reverted: ["a", "b"],
				skipped: [{ path: "p", reason: "snapshot_too_large" }],
			}).message,
		).toBe("Undid 2 changes. 1 file skipped (no saved copy).");
	});

	it("shows paths relative to the workspace, case-insensitively on Windows", () => {
		expect(displayPath("C:\\Proj\\src\\a.ts", "c:\\proj")).toBe("src/a.ts");
		expect(displayPath("/home/u/p/x.ts", "/home/u/p/")).toBe("x.ts");
		expect(displayPath("D:\\other\\x.ts", "C:\\proj")).toBe("D:\\other\\x.ts");
	});

	it("the client sends only session and change ids", async () => {
		const invoke = vi.fn(async () => ({}));
		const client = createFileChangesClient(invoke as never);
		await client.revert("s1", "c1", true);
		await client.revertAll("s1");
		expect(invoke).toHaveBeenNthCalledWith(1, "file_change_revert", {
			sessionId: "s1",
			changeId: "c1",
			force: true,
		});
		expect(invoke).toHaveBeenNthCalledWith(2, "file_changes_revert_all", {
			sessionId: "s1",
			force: false,
		});
	});
});
