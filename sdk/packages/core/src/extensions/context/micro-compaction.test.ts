import type { MessageWithMetadata } from "@cline/shared";
import { describe, expect, test } from "vitest";
import { microCompactResolvedToolOutputs } from "./compaction";

describe("microCompactResolvedToolOutputs", () => {
	test("prunes large tool_result bodies older than recent turns while keeping recent turns intact", () => {
		const bigBody = "line\n".repeat(120);
		const messages: MessageWithMetadata[] = [
			{ role: "user", content: "start" },
			{ role: "assistant", content: "turn 1" },
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "t1",
						name: "read_file",
						content: bigBody,
					},
				],
			},
			{ role: "assistant", content: "turn 2" },
			{ role: "assistant", content: "turn 3" },
			{ role: "assistant", content: "turn 4" },
			{ role: "assistant", content: "turn 5" },
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "t2",
						name: "read_file",
						content: bigBody,
					},
				],
			},
		];

		const res = microCompactResolvedToolOutputs(messages, 4);
		expect(res.prunedCount).toBe(1);
		const oldPart = (res.messages[2]?.content as Array<{ content: string }>)[0];
		expect(oldPart?.content).toMatch(/^\[Pruned output of read_file, \d+ lines\]$/);
		const recentPart = (res.messages[7]?.content as Array<{ content: string }>)[0];
		expect(recentPart?.content).toBe(bigBody);
	});
});
