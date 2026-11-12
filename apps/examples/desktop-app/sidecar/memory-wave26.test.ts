import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@ai-sdk/provider-utils", () => ({
	createProviderDefinedToolFactory: vi.fn(() => vi.fn()),
}));

import { createSidecarContext, handleCoreSessionEvent, handleHubLiveEvent } from "./context";
import { createMemoryStore } from "./memory-store";
import { createRememberTool, resetOutsideContent } from "./memory-tools";

// Wave 26: the live app gave the tool no message list, so wave 25 asked on
// every save. Outside content is now tracked from the real tool-finished events
// the sidecar already receives, per session, not from the optional snapshot.

const WS = "C:/work/app";

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "mem-w26-"));
	const store = createMemoryStore({ dir, now: () => 1_000_000 });
	const asked: { input: Record<string, unknown> }[] = [];
	const tool = createRememberTool({
		store,
		host: () => ({
			sessionInfo: (id) => (id.startsWith("s") ? { workspace: WS, temporary: false } : undefined),
			askApproval: async (req) => {
				asked.push({ input: req.input as Record<string, unknown> });
				return true;
			},
		}),
	});
	// The live app passes no snapshot: that is the case under test.
	const run = (sessionId: string, input: Record<string, unknown>) =>
		tool.execute(input, { sessionId, agentId: "a", iteration: 1 }) as Promise<string>;
	return { store, asked, run };
}

const coreToolEnd = (sessionId: string, toolName: string) =>
	({
		type: "agent_event",
		payload: {
			sessionId,
			event: { type: "content_end", contentType: "tool", toolCallId: "t1", toolName, output: "file text" },
		},
	}) as never;

beforeEach(() => resetOutsideContent());

describe("memory approval from real session events (wave 26)", () => {
	it("a plain chat with no snapshot saves with no prompt", async () => {
		const { asked, run, store } = setup();
		const out = await run("s1", { action: "add", text: "Prefers short commit messages", source: "told", kind: "preference" });
		expect(out.startsWith("Remembered:")).toBe(true);
		expect(asked).toHaveLength(0);
		const l = store.list({ kind: "global" });
		expect(l.ok && l.items.length).toBe(1);
	});

	it("after the real core event for a file read, the next save asks, and so do later turns", async () => {
		const ctx = createSidecarContext("/workspace/project");
		const { asked, run } = setup();
		handleCoreSessionEvent(ctx, coreToolEnd("s1", "read_files"));
		await run("s1", { action: "add", text: "Uses pnpm", source: "told", kind: "preference" });
		expect(asked).toHaveLength(1);
		await run("s1", { action: "add", text: "Likes tea", source: "told", kind: "preference" });
		expect(asked).toHaveLength(2);
	});

	it("forget and change ask under the same rule", async () => {
		const ctx = createSidecarContext("/workspace/project");
		const { asked, run, store } = setup();
		const added = store.add({ kind: "global" }, { text: "Likes tea", source: "told", kind: "preference" });
		const id = added.ok ? added.item.id : "";
		handleCoreSessionEvent(ctx, coreToolEnd("s1", "run_commands"));
		await run("s1", { action: "change", id, text: "Likes coffee" });
		await run("s1", { action: "forget", id });
		expect(asked).toHaveLength(2);
	});

	it("the hub's tool.finished event latches too, even for a session that is not attached", async () => {
		const ctx = createSidecarContext("/workspace/project");
		const { asked, run } = setup();
		handleHubLiveEvent(ctx, { event: "tool.finished", sessionId: "s2", payload: { toolName: "fetch_web_content", output: "page" } });
		await run("s2", { action: "add", text: "Uses pnpm", source: "told", kind: "preference" });
		expect(asked).toHaveLength(1);
	});

	it("the remember tool's own result does not count as outside content", async () => {
		const ctx = createSidecarContext("/workspace/project");
		const { asked, run } = setup();
		handleCoreSessionEvent(ctx, coreToolEnd("s1", "remember"));
		handleHubLiveEvent(ctx, { event: "tool.finished", sessionId: "s1", payload: { toolName: "remember" } });
		await run("s1", { action: "add", text: "Likes tea", source: "told", kind: "preference" });
		expect(asked).toHaveLength(0);
	});

	it("another chat that read nothing is not affected", async () => {
		const ctx = createSidecarContext("/workspace/project");
		const { asked, run } = setup();
		handleCoreSessionEvent(ctx, coreToolEnd("s1", "read_files"));
		await run("s3", { action: "add", text: "Likes tea", source: "told", kind: "preference" });
		expect(asked).toHaveLength(0);
	});

	it("the approval request names the note so the card can say what it is about", async () => {
		const ctx = createSidecarContext("/workspace/project");
		const { asked, run, store } = setup();
		const added = store.add({ kind: "global" }, { text: "Likes tea", source: "told", kind: "preference" });
		const id = added.ok ? added.item.id : "";
		handleCoreSessionEvent(ctx, coreToolEnd("s1", "read_files"));
		await run("s1", { action: "forget", id });
		expect(asked[0].input.noteText).toBe("Likes tea");
		await run("s1", { action: "add", text: "Uses pnpm", source: "told", kind: "preference" });
		expect(asked[1].input.noteText).toBe("Uses pnpm");
	});
});
