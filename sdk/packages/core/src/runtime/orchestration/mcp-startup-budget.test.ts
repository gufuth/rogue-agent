import { describe, expect, it } from "vitest";
import { raceMcpStartup, resolveMcpStartupBudgetMs } from "./runtime-builder";

describe("MCP startup budget", () => {
	it("defaults to 25 seconds and reads the environment", () => {
		expect(resolveMcpStartupBudgetMs({})).toBe(25_000);
		expect(resolveMcpStartupBudgetMs({ ROGUE_MCP_STARTUP_SECONDS: "30" })).toBe(
			30_000,
		);
		expect(resolveMcpStartupBudgetMs({ ROGUE_MCP_STARTUP_SECONDS: "0" })).toBe(
			0,
		);
		expect(resolveMcpStartupBudgetMs({ ROGUE_MCP_STARTUP_SECONDS: "abc" })).toBe(
			25_000,
		);
	});

	it("passes a fast server through", async () => {
		await expect(
			raceMcpStartup(Promise.resolve(["tool"]), 1000, "fast"),
		).resolves.toEqual(["tool"]);
	});

	it("skips a slow server with a named error, without a late rejection", async () => {
		const slow = new Promise<string[]>((_, reject) =>
			setTimeout(() => reject(new Error("late")), 120),
		);
		await expect(raceMcpStartup(slow, 20, "slow")).rejects.toThrow(
			'MCP server "slow" did not start within 0s',
		);
		await new Promise((r) => setTimeout(r, 200));
	});
});
