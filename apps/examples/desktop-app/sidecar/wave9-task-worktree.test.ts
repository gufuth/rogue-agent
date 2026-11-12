import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SqliteSessionStore } from "@cline/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCommand } from "./commands";
import type { SidecarContext } from "./types";

let sandbox: string;
let repo: string;

function git(cwd: string, ...args: string[]): string {
	return execFileSync(
		"git",
		["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
		{ cwd, encoding: "utf8" },
	).trim();
}

beforeEach(() => {
	sandbox = mkdtempSync(join(tmpdir(), "cline-worktree9-"));
	repo = join(sandbox, "my-app");
	git(sandbox, "init", "-q", "-b", "main", repo);
	git(repo, "commit", "-q", "--allow-empty", "-m", "init");
	vi.stubEnv("CLINE_DIR", join(sandbox, "cline-dir"));
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(sandbox, { recursive: true, force: true });
});

async function makeWorktree() {
	return (await handleCommand({} as unknown as SidecarContext, "create_git_worktree", {
		cwd: repo,
	})) as { path: string; branch: string };
}

function sessionRecord(sessionId: string, cwd: string) {
	return {
		sessionId,
		source: "desktop",
		pid: 1,
		startedAt: new Date().toISOString(),
		status: "completed",
		interactive: true,
		provider: "cline",
		model: "test",
		cwd,
		workspaceRoot: cwd,
		enableTools: true,
		enableSpawn: false,
		enableTeams: false,
		isSubagent: false,
	};
}

async function deleteSession(store: SqliteSessionStore, sessionId: string) {
	const events: Array<{ name: string; payload: unknown }> = [];
	const ctx = {
		liveSessions: new Map(),
		sessionEnvironmentIds: new Map(),
		wsClients: new Set([{ send: (raw: string) => events.push(JSON.parse(raw).event) }]),
		runtimeBindings: new Map([
			[
				"local",
				{
					kind: "local",
					environmentId: "local",
					sessionManager: { get: async () => ({}), delete: async () => true },
				},
			],
		]),
		logger: { log: vi.fn(), error: vi.fn(), debug: vi.fn() },
	} as unknown as SidecarContext;
	const deleted = await handleCommand(ctx, "delete_chat_session", { sessionId });
	store.close();
	return { deleted, events };
}

describe("wave 9, item 3: deleting a chat never destroys the task's code", () => {
	it("keeps the worktree and the file when there are uncommitted changes", async () => {
		const worktree = await makeWorktree();
		writeFileSync(join(worktree.path, "wip.txt"), "unsaved work");
		const store = new SqliteSessionStore();
		store.create(sessionRecord("s9-dirty", worktree.path) as never);

		const { deleted, events } = await deleteSession(store, "s9-dirty");

		expect(deleted).toBe(true);
		expect(existsSync(join(worktree.path, "wip.txt"))).toBe(true);
		expect(readFileSync(join(worktree.path, "wip.txt"), "utf8")).toBe("unsaved work");
		expect(git(repo, "branch", "--list", worktree.branch)).toContain(worktree.branch);
		const payload = events.find((e) => e.name === "session_deleted")?.payload as {
			removedWorktree?: unknown;
			keptWorktree?: { path?: string; reason?: string };
		};
		expect(payload?.removedWorktree).toBeUndefined();
		expect(payload?.keptWorktree?.path).toBe(worktree.path);
		expect(payload?.keptWorktree?.reason).toMatch(/not saved|uncommitted|changes/i);
	});

	it("keeps the worktree and branch when the task has commits nowhere else", async () => {
		const worktree = await makeWorktree();
		writeFileSync(join(worktree.path, "feature.txt"), "done work");
		git(worktree.path, "add", "-A");
		git(worktree.path, "commit", "-q", "-m", "task work");
		const store = new SqliteSessionStore();
		store.create(sessionRecord("s9-commits", worktree.path) as never);

		const { events } = await deleteSession(store, "s9-commits");

		expect(existsSync(worktree.path)).toBe(true);
		expect(git(repo, "branch", "--list", worktree.branch)).toContain(worktree.branch);
		const payload = events.find((e) => e.name === "session_deleted")?.payload as {
			keptWorktree?: { reason?: string };
		};
		expect(payload?.keptWorktree?.reason).toMatch(/commit/i);
	});

	it("still removes a clean worktree whose branch holds nothing extra", async () => {
		const worktree = await makeWorktree();
		const store = new SqliteSessionStore();
		store.create(sessionRecord("s9-clean", worktree.path) as never);

		await deleteSession(store, "s9-clean");

		expect(existsSync(worktree.path)).toBe(false);
		expect(existsSync(dirname(worktree.path))).toBe(false);
		expect(git(repo, "branch", "--list", worktree.branch)).toBe("");
	});

	it("rolling back a worktree whose session never started also refuses to drop work", async () => {
		const worktree = await makeWorktree();
		writeFileSync(join(worktree.path, "wip.txt"), "unsaved work");
		const ctx = { logger: { log: vi.fn(), error: vi.fn(), debug: vi.fn() } } as unknown as SidecarContext;

		await handleCommand(ctx, "remove_git_worktree", { path: worktree.path });

		expect(existsSync(join(worktree.path, "wip.txt"))).toBe(true);
	});
});
