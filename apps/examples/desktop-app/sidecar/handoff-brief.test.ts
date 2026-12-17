import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildEscalationHandoff } from "./handoff-brief";

describe("buildEscalationHandoff", () => {
	const dirs: string[] = [];

	afterEach(() => {
		for (const d of dirs.splice(0)) {
			rmSync(d, { recursive: true, force: true });
		}
	});

	it("blocks escalation when .rogue-local-only exists in workspace", () => {
		const dir = mkdtempSync(join(tmpdir(), "rogue-local-only-"));
		dirs.push(dir);
		writeFileSync(join(dir, ".rogue-local-only"), "strict", "utf8");

		const res = buildEscalationHandoff({
			workspaceRoot: dir,
			goal: "Fix auth",
			messages: [{ role: "user", content: "Help" }],
		});
		expect(res.blocked).toBe(true);
	});

	it("strips <think> blocks, redacts secrets, and caps output <= 8,000 chars", () => {
		const dir = mkdtempSync(join(tmpdir(), "rogue-handoff-"));
		dirs.push(dir);

		const longMsg = "detail ".repeat(2_000);
		const res = buildEscalationHandoff({
			workspaceRoot: dir,
			goal: "Fix billing endpoint",
			messages: [
				{
					role: "assistant",
					content: `<think>secret chain of thought</think>Checked key sk-or-v1-1234567890abcdef1234567890abcdef. ${longMsg}`,
				},
			],
		});
		expect(res.blocked).toBe(false);
		if (!res.blocked) {
			expect(res.brief).not.toContain("secret chain of thought");
			expect(res.brief).not.toContain("sk-or-v1-1234567890");
			expect(res.charCount).toBeLessThanOrEqual(8_000);
		}
	});
});
