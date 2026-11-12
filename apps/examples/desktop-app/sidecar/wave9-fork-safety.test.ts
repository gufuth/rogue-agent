import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatSessionCommand } from "./chat-session";
import type { SidecarContext } from "./types";

const originalDataDir = process.env.CLINE_SESSION_DATA_DIR;
let dataDir = "";

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "rogue-fork-safety-"));
	process.env.CLINE_SESSION_DATA_DIR = join(dataDir, "sessions");
});
afterEach(() => {
	if (originalDataDir === undefined) delete process.env.CLINE_SESSION_DATA_DIR;
	else process.env.CLINE_SESSION_DATA_DIR = originalDataDir;
	rmSync(dataDir, { force: true, recursive: true });
});

describe("wave 9, item 5: editing an earlier message keeps the files safety net", () => {
	it("saves the files first, so Undo last restore can bring them back", async () => {
		const repo = join(dataDir, "repo");
		const run = (...args: string[]) =>
			execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
		mkdirSync(repo);
		run("init", "-q");
		run("config", "user.email", "t@example.com");
		run("config", "user.name", "t");
		writeFileSync(join(repo, "app.txt"), "checkpoint\n");
		run("add", "-A");
		run("commit", "-q", "-m", "c");
		writeFileSync(join(repo, "app.txt"), "my later work\n");

		const sessionId = `fork-safety-${Date.now()}`;
		const messages = [
			{ role: "user" as const, content: "one" },
			{ role: "assistant" as const, content: "two" },
		];
		const restore = vi.fn(async () => {
			writeFileSync(join(repo, "app.txt"), "checkpoint\n");
			return {
				sessionId: "edited-fork",
				messages,
				checkpoint: { ref: "c", createdAt: 1, runCount: 1 },
			};
		});
		const ctx = {
			liveSessions: new Map([
				[
					sessionId,
					{
						config: { cwd: repo },
						messages,
						promptsInQueue: [],
						busy: false,
						startedAt: Date.now(),
						status: "idle",
					},
				],
			]),
			restoringWorkspacePaths: new Set(),
			pendingApprovals: new Map(),
			pendingQuestions: new Map(),
			streamIndices: new Map(),
			wsClients: new Set(),
			activeEnvironmentId: "local",
			sessionEnvironmentIds: new Map(),
			runtimeBindings: new Map([
				[
					"local",
					{
						environmentId: "local",
						kind: "local",
						workspaceRoot: repo,
						sessionManager: {
							get: vi.fn(async () => ({
								sessionId,
								status: "idle",
								cwd: repo,
								workspaceRoot: repo,
								source: "desktop",
								metadata: {
									checkpoint: {
										latest: { ref: "c", createdAt: 1, runCount: 1 },
										history: [{ ref: "c", createdAt: 1, runCount: 1 }],
									},
								},
							})),
							readMessages: vi.fn(async () => messages),
							restore,
							pendingPrompts: { list: vi.fn(async () => []) },
						},
					},
				],
			]),
		} as unknown as SidecarContext;

		await handleChatSessionCommand(ctx, {
			action: "fork",
			sessionId,
			forkBeforeRunCount: 1,
			config: { cwd: repo, provider: "cline", model: "test-model" },
		});
		expect(restore).toHaveBeenCalledTimes(1);
		expect(readFileSync(join(repo, "app.txt"), "utf8")).toBe("checkpoint\n");

		// The same journal the explicit restore uses must now hold an undoable entry.
		const journal = (await handleChatSessionCommand(ctx, {
			action: "restore_journal",
			sessionId,
			config: { cwd: repo },
		})) as { entry?: { id: string } | null };
		expect(journal.entry?.id).toBeTruthy();

		await handleChatSessionCommand(ctx, {
			action: "undo_restore",
			sessionId,
			restoreId: journal.entry?.id,
			config: { cwd: repo },
		});
		expect(readFileSync(join(repo, "app.txt"), "utf8")).toBe("my later work\n");
	});
});
