import type * as LlmsProviders from "@cline/llms";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createContextCompactionPrepareTurn } from "./compaction";

/**
 * Wave 13 item 19b: an agentic summarizer that returns no usable text must
 * fall back to basic compaction, not skip compaction and keep the oversized
 * context.
 */
const createHandlerMock = vi.fn();

vi.mock("@cline/llms", () => ({
	createHandlerAsync: (config: unknown) => createHandlerMock(config),
}));

async function* streamChunks(
	chunks: Record<string, unknown>[],
): AsyncGenerator<Record<string, unknown>> {
	for (const chunk of chunks) {
		yield chunk;
	}
}

beforeEach(() => {
	createHandlerMock.mockReset();
});

async function runWithSummarizerChunks(chunks: Record<string, unknown>[]) {
	createHandlerMock.mockReturnValue({
		createMessage: vi.fn(() => streamChunks(chunks)),
	});
	const log = vi.fn();
	const messages: LlmsProviders.Message[] = [
		{ role: "user", content: "Original task" },
		{ role: "assistant", content: `Old answer ${"x".repeat(500)}` },
		{ role: "user", content: "Older follow-up" },
		{ role: "assistant", content: "Older response" },
		{ role: "user", content: "Latest request" },
	];
	const prepareTurn = createContextCompactionPrepareTurn({
		providerId: "anthropic",
		modelId: "mock-model",
		providerConfig: {
			providerId: "anthropic",
			modelId: "mock-model",
		} as LlmsProviders.ProviderConfig,
		compaction: {
			enabled: true,
			strategy: "agentic",
			preserveRecentTokens: 1,
		},
		logger: { debug: vi.fn(), log },
	});
	const result = await prepareTurn?.({
		agentId: "agent-1",
		conversationId: "conv-1",
		parentAgentId: null,
		iteration: 1,
		abortSignal: new AbortController().signal,
		systemPrompt: "You are helpful.",
		tools: [],
		messages,
		apiMessages: messages,
		model: {
			id: "mock-model",
			provider: "anthropic",
			info: { id: "mock-model", maxInputTokens: 10 },
		},
	});
	return { result, log };
}

describe("agentic compaction with no usable summary text", () => {
	it("falls back to basic compaction when the summarizer returns only reasoning", async () => {
		const { result, log } = await runWithSummarizerChunks([
			{ type: "reasoning", id: "r", reasoning: "thinking..." },
			{ type: "done", id: "r", success: true, incompleteReason: "max_output_tokens" },
		]);

		expect(result?.messages).toBeDefined();
		expect(result?.messages[0]?.metadata?.kind).not.toBe("compaction_summary");
		expect(log).toHaveBeenCalledWith(
			expect.stringMatching(/falling back to basic compaction/i),
			expect.anything(),
		);
	});

	it("falls back when the summarizer returns whitespace only", async () => {
		const { result } = await runWithSummarizerChunks([
			{ type: "text", id: "t", text: "   \n  " },
			{ type: "done", id: "t", success: true },
		]);

		expect(result?.messages).toBeDefined();
		expect(result?.messages[0]?.metadata?.kind).not.toBe("compaction_summary");
	});

	it("still uses the agentic summary when the summarizer returns text", async () => {
		const { result } = await runWithSummarizerChunks([
			{ type: "text", id: "t", text: "## Goal\nKeep going" },
			{ type: "done", id: "t", success: true },
		]);

		expect(result?.messages[0]?.metadata?.kind).toBe("compaction_summary");
	});
});
