import { describe, expect, it } from "vitest";
import { inferHydratedChatStatus } from "./helpers";

const answered = [
	{ id: "u", sessionId: "s", role: "user" as const, content: "p", createdAt: 1 },
	{ id: "a", sessionId: "s", role: "assistant" as const, content: "I tried, then gave up.", createdAt: 2 },
];

describe("wave 10, item 8: a trailing assistant message never decides the status", () => {
	it("a running record that ends on narration stays running", () => {
		expect(inferHydratedChatStatus("running", answered)).toBe("running");
	});
	it("failed and cancelled records keep their terminal status", () => {
		expect(inferHydratedChatStatus("failed", answered)).toBe("failed");
		expect(inferHydratedChatStatus("cancelled", answered)).toBe("cancelled");
	});
});
