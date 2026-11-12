import { describe, expect, it } from "vitest";
import { detectStall, type StallMessage } from "./stall";

const tool = (
	toolName: string,
	result: unknown,
	isError: boolean,
	extra: Partial<StallMessage["meta"]> = {},
): StallMessage => ({
	role: "tool",
	content: JSON.stringify({ toolName, input: { path: "a.ts" }, result, isError }),
	meta: { toolName, ...extra },
});
const failed = (n: number) =>
	tool("edit_file", { success: false, error: `ENOENT no such file (attempt ${n})` }, true);
const user = (content = "go"): StallMessage => ({ role: "user", content });

describe("detectStall (wave 13, item 10)", () => {
	it("does not stall a new request because of an old three-failure streak", () => {
		const old = [user("first"), failed(1), failed(2), failed(3)];
		expect(detectStall(old).stalled).toBe(true);
		const next = [...old, user("second"), failed(4)];
		expect(detectStall(next).stalled).toBe(false);
	});

	it("only counts the trailing streak, not an earlier one in the same request", () => {
		const messages = [
			user(),
			failed(1),
			failed(2),
			failed(3),
			tool("edit_file", { ok: true }, false),
			failed(4),
		];
		expect(detectStall(messages).stalled).toBe(false);
	});

	it("does not count a successful result whose text says error", () => {
		const fine = () => tool("read_file", "the error handler is in a.ts, failed tests are listed", false);
		expect(detectStall([user(), fine(), fine(), fine(), fine()]).stalled).toBe(false);
	});

	it("counts structured failures in the current request", () => {
		expect(detectStall([user(), failed(1), failed(2), failed(3)]).stalled).toBe(true);
	});

	it("ignores steering notes that are not a new request", () => {
		const steer: StallMessage = {
			role: "user",
			content: "[SYSTEM] remember to finish",
			meta: { userRunSpan: 0 } as StallMessage["meta"],
		};
		expect(detectStall([user(), failed(1), steer, failed(2), failed(3)]).stalled).toBe(true);
	});
});
