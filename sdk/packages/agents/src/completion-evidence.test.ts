import { describe, expect, it } from "vitest";
import type { AgentModel, AgentModelEvent, AgentTool } from "@cline/shared";
import { AgentRuntime } from "./agent-runtime";
import {
	createRunEvidenceLedger,
	evaluateCompletionEvidence,
	recordToolEvidence,
} from "./completion-evidence";

function createScriptedModel(
	turns: Array<(iteration: number) => AgentModelEvent[]>,
): AgentModel {
	let idx = 0;
	return {
		async *stream() {
			const events = turns[idx] ? turns[idx](idx) : turns[turns.length - 1](idx);
			idx += 1;
			for (const ev of events) yield ev;
		},
	};
}

describe("completion-evidence ledger", () => {
	it("tracks edits, failed commands, and verification state across edits", () => {
		const ledger = createRunEvidenceLedger();
		recordToolEvidence(ledger, {
			toolName: "editor",
			input: { path: "src/app.ts", old_text: "a", new_text: "b" },
			output: { success: true },
			isError: false,
		});
		expect(ledger.successfulEdits).toBe(1);
		expect(ledger.verifiedAfterLastEdit).toBe(false);

		// Failed command does not count as verification
		recordToolEvidence(ledger, {
			toolName: "run_commands",
			input: { command: "npm test" },
			output: { success: false, error: "Exit code 1" },
			isError: false,
		});
		expect(ledger.verifiedAfterLastEdit).toBe(false);

		// Passing command verifies
		recordToolEvidence(ledger, {
			toolName: "run_commands",
			input: { command: "npm test" },
			output: { success: true, result: "ok" },
			isError: false,
		});
		expect(ledger.verifiedAfterLastEdit).toBe(true);

		// Subsequent edit invalidates prior verification until checked again
		recordToolEvidence(ledger, {
			toolName: "apply_patch",
			input: { input: "*** Begin Patch\n*** Update File: src/app.ts\n*** End Patch" },
			output: { success: true },
			isError: false,
		});
		expect(ledger.verifiedAfterLastEdit).toBe(false);

		// Re-reading the edited file counts as read-back verification
		recordToolEvidence(ledger, {
			toolName: "read_files",
			input: { path: "src/app.ts" },
			output: [{ success: true, result: "b" }],
			isError: false,
		});
		expect(ledger.verifiedAfterLastEdit).toBe(true);
	});

	it("catches unbacked claims even after read-only tools ran", () => {
		const ledger = createRunEvidenceLedger();
		recordToolEvidence(ledger, {
			toolName: "read_files",
			input: { path: "src/app.ts" },
			output: [{ success: true, result: "a" }],
			isError: false,
		});
		const verdict = evaluateCompletionEvidence({
			ledger,
			assistantText: "I've updated src/app.ts with the fix.",
		});
		expect(verdict.ok).toBe(false);
		if (!verdict.ok) {
			expect(verdict.reason).toBe("unbacked_edit_claim");
		}
	});

	it("allows read-only Q&A and plan mode without friction", () => {
		const ledger = createRunEvidenceLedger();
		expect(
			evaluateCompletionEvidence({
				ledger,
				assistantText: "Here is how the authentication module works.",
			}).ok,
		).toBe(true);

		recordToolEvidence(ledger, {
			toolName: "editor",
			input: { path: "plan.md" },
			output: { success: true },
			isError: false,
		});
		expect(
			evaluateCompletionEvidence({
				ledger,
				assistantText: "Drafted plan.",
				isPlanOnlyMode: true,
			}).ok,
		).toBe(true);
	});
});

describe("AgentRuntime evidence gate & pre-retry reconciliation", () => {
	it("nudges once when edits are unverified before completing", async () => {
		const editorTool: AgentTool = {
			name: "editor",
			description: "edit",
			inputSchema: { type: "object" },
			execute: async () => ({ success: true, result: "edited" }),
		};
		const runCmdTool: AgentTool = {
			name: "run_commands",
			description: "run",
			inputSchema: { type: "object" },
			execute: async () => ({ success: true, result: "all tests passed" }),
		};

		let cmdCalled = 0;
		const model = createScriptedModel([
			() => [
				{
					type: "tool-call-delta",
					toolCallId: "tc-1",
					toolName: "editor",
					input: { path: "foo.ts", new_text: "x" },
				},
				{ type: "finish", reason: "tool-calls" },
			],
			() => [
				{ type: "text-delta", text: "All done!" },
				{ type: "finish", reason: "stop" },
			],
			() => {
				cmdCalled += 1;
				return [
					{
						type: "tool-call-delta",
						toolCallId: "tc-2",
						toolName: "run_commands",
						input: { command: "npm test" },
					},
					{ type: "finish", reason: "tool-calls" },
				];
			},
			() => [
				{ type: "text-delta", text: "Verified: npm test passed." },
				{ type: "finish", reason: "stop" },
			],
		]);

		const runtime = new AgentRuntime({
			model,
			tools: [editorTool, runCmdTool],
		});
		const result = await runtime.run("Fix foo.ts");
		expect(result.status).toBe("completed");
		expect(cmdCalled).toBe(1);
		const lastMsg = result.messages[result.messages.length - 1];
		const lastText = lastMsg?.content.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
		expect(lastText).toContain("Verified");
	});

	it("reconciles via verifyBeforeRetry without double-executing a mutation", async () => {
		let executeCalls = 0;
		const statefulEditTool: AgentTool = {
			name: "editor",
			description: "edit",
			inputSchema: { type: "object" },
			retryable: false,
			maxRetries: 0,
			verifyBeforeRetry: async () => ({
				action: "reconciled",
				output: { success: true, result: "Verified on disk: edit already applied." },
			}),
			execute: async () => {
				executeCalls += 1;
				throw new Error("EBUSY: resource busy or locked");
			},
		};

		const model = createScriptedModel([
			() => [
				{
					type: "tool-call-delta",
					toolCallId: "tc-edit",
					toolName: "editor",
					input: { path: "foo.ts", new_text: "ok" },
				},
				{ type: "finish", reason: "tool-calls" },
			],
			() => [
				{ type: "text-delta", text: "Done." },
				{ type: "finish", reason: "stop" },
			],
		]);

		const runtime = new AgentRuntime({
			model,
			tools: [statefulEditTool],
			maxIterations: 2,
		});
		const result = await runtime.run("Edit foo.ts");
		expect(executeCalls).toBe(1);
		expect(result.status).toBe("completed");
	});

	it("retries transient failure on retryable read-only tool", async () => {
		let attempts = 0;
		const readTool: AgentTool = {
			name: "read_files",
			description: "read",
			inputSchema: { type: "object" },
			retryable: true,
			maxRetries: 1,
			execute: async () => {
				attempts += 1;
				if (attempts === 1) {
					return [{ success: false, error: "Error reading file: EBUSY" }];
				}
				return [{ success: true, result: "hello" }];
			},
		};

		const model = createScriptedModel([
			() => [
				{
					type: "tool-call-delta",
					toolCallId: "tc-read",
					toolName: "read_files",
					input: { path: "foo.ts" },
				},
				{ type: "finish", reason: "tool-calls" },
			],
			() => [
				{ type: "text-delta", text: "Read foo.ts." },
				{ type: "finish", reason: "stop" },
			],
		]);

		const runtime = new AgentRuntime({
			model,
			tools: [readTool],
		});
		const result = await runtime.run("Read foo.ts");
		expect(attempts).toBe(2);
		expect(result.status).toBe("completed");
	});

	it("wraps up gracefully at maxIterations (>= 4) instead of throwing a raw error", async () => {
		const readTool: AgentTool = {
			name: "read_files",
			description: "read",
			inputSchema: { type: "object" },
			execute: async () => [{ success: true, result: "ok" }],
		};

		let callNum = 0;
		const model = createScriptedModel([
			() => {
				callNum += 1;
				return [
					{
						type: "tool-call-delta",
						toolCallId: `tc-${callNum}`,
						toolName: "read_files",
						input: { path: `file${callNum}.ts` },
					},
					{ type: "finish", reason: "tool-calls" },
				];
			},
			() => {
				callNum += 1;
				return [
					{
						type: "tool-call-delta",
						toolCallId: `tc-${callNum}`,
						toolName: "read_files",
						input: { path: `file${callNum}.ts` },
					},
					{ type: "finish", reason: "tool-calls" },
				];
			},
			() => {
				callNum += 1;
				return [
					{
						type: "tool-call-delta",
						toolCallId: `tc-${callNum}`,
						toolName: "read_files",
						input: { path: `file${callNum}.ts` },
					},
					{ type: "finish", reason: "tool-calls" },
				];
			},
			() => {
				callNum += 1;
				return [
					{
						type: "tool-call-delta",
						toolCallId: `tc-${callNum}`,
						toolName: "read_files",
						input: { path: `file${callNum}.ts` },
					},
					{ type: "finish", reason: "tool-calls" },
				];
			},
			// Wrap-up turn after step limit notice
			() => [
				{ type: "text-delta", text: "Here is what I found so far." },
				{ type: "finish", reason: "stop" },
			],
		]);

		const runtime = new AgentRuntime({
			model,
			tools: [readTool],
			maxIterations: 4,
		});
		const result = await runtime.run("Inspect files");
		expect(result.status).toBe("completed");
		expect(callNum).toBe(4);
		const lastMsg = result.messages[result.messages.length - 1];
		const lastText = lastMsg?.content.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
		expect(lastText).toContain("Here is what I found so far.");
	});

	it("emits local_read_budget_guard after 3 reads of the same file on local provider", async () => {
		const readTool: AgentTool = {
			name: "read_files",
			description: "read",
			inputSchema: { type: "object" },
			execute: async () => [{ success: true, result: "chunk" }],
		};

		const notices: string[] = [];
		const model = createScriptedModel([
			() => [
				{ type: "tool-call-delta", toolCallId: "r1", toolName: "read_files", input: { path: "big.mjs", start_line: 1, end_line: 400 } },
				{ type: "finish", reason: "tool-calls" },
			],
			() => [
				{ type: "tool-call-delta", toolCallId: "r2", toolName: "read_files", input: { path: "big.mjs", start_line: 401, end_line: 800 } },
				{ type: "finish", reason: "tool-calls" },
			],
			() => [
				{ type: "tool-call-delta", toolCallId: "r3", toolName: "read_files", input: { path: "big.mjs", start_line: 801, end_line: 1137 } },
				{ type: "finish", reason: "tool-calls" },
			],
			() => [
				{ type: "text-delta", text: "Summarized big.mjs." },
				{ type: "finish", reason: "stop" },
			],
		]);

		const runtime = new AgentRuntime({
			model,
			tools: [readTool],
			messageModelInfo: { id: "ternary-bonsai-2.5-27b", provider: "lmstudio" },
		});
		runtime.subscribe((ev) => {
			if (ev.type === "status-notice" && ev.metadata?.kind === "local_read_budget_guard") {
				notices.push(ev.message);
			}
		});
		const result = await runtime.run("Check big.mjs");
		expect(result.status).toBe("completed");
		expect(notices.length).toBe(1);
		expect(notices[0]).toContain("big.mjs");
	});
});
