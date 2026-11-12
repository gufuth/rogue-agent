import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawn: spawnMock,
}));

import { handleCommand } from "./commands";
import type { SidecarContext } from "./types";

const seen: number[] = [];
function fakeChild(afterTick: (child: EventEmitter) => void) {
	const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
	setTimeout(() => afterTick(child), 0);
	return child;
}

const ctx = {
	activeEnvironmentId: "local",
	runtimeBindings: new Map([["local", { environmentId: "local", kind: "local" }]]),
} as unknown as SidecarContext;

beforeEach(() => {
	spawnMock.mockReset();
	seen.length = 0;
});

describe("wave 9, item 10: Open the result never crashes the app", () => {
	it("answers with a plain error when the opener program cannot start", async () => {
		const folder = mkdtempSync(join(tmpdir(), "rogue-open-"));
		spawnMock.mockImplementation(() =>
			fakeChild((child) => {
				// Without a listener this throws, which is the crash being tested.
				seen.push(child.listenerCount("error"));
				child.emit("error", Object.assign(new Error("spawn explorer.exe ENOENT"), { code: "ENOENT" }));
			}),
		);
		const outcome = await handleCommand(ctx, "open_local_path", { path: folder }).then(
			() => null,
			(error: Error) => error,
		);
		expect(seen).toEqual([1]);
		expect(spawnMock).toHaveBeenCalledTimes(1);
		expect(outcome).toBeInstanceOf(Error);
		expect(outcome?.message).toMatch(/could not open/i);
		expect(outcome?.message).not.toMatch(/ENOENT|spawn/);
	});

	it("still opens a folder when the opener starts normally", async () => {
		const folder = mkdtempSync(join(tmpdir(), "rogue-open-"));
		spawnMock.mockImplementation(() => fakeChild((child) => child.emit("spawn")));
		await expect(handleCommand(ctx, "open_local_path", { path: folder })).resolves.toEqual({
			opened: true,
			path: folder,
		});
	});
});
