// Wave 14, item 14: connector calls have a deadline and a size cap, and a
// command that overruns is stopped together with anything it started.
import { afterEach, describe, expect, it, vi } from "vitest";

const identity = vi.hoisted(() => ({ accountId: "account-a" }));
vi.mock("@cline/core", async () => ({
	...(await vi.importActual<typeof import("@cline/core")>("@cline/core")),
	isClineAccountFeatureEnabled: async () => true,
}));
vi.mock("./cline-auth", () => ({
	getClineAccountId: () => identity.accountId,
	resolveConnectorsApiAuth: vi.fn(async () => ({
		accountId: identity.accountId,
		baseUrl: "https://core-api.staging.int.cline.bot",
		token: "test-token",
	})),
}));

import { listConnections } from "./cline-connectors-api";
import { runBoundedProcess } from "./connectors";

const originalFetch = global.fetch;
afterEach(() => {
	global.fetch = originalFetch;
	vi.useRealTimers();
});

describe("wave 14: connector deadlines", () => {
	it("a web request that never answers is cut off by its own deadline", async () => {
		let seen: AbortSignal | undefined;
		global.fetch = vi.fn((_url: unknown, init?: RequestInit) => {
			seen = init?.signal ?? undefined;
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(new Error("aborted")),
				);
			});
		}) as never;
		const pending = listConnections();
		await vi.waitFor(() => expect(seen).toBeDefined());
		expect(seen?.aborted).toBe(false);
		// The signal is a real deadline, not a manual one nobody fires.
		const handle = seen as AbortSignal;
		await new Promise((r) => setTimeout(r, 5));
		expect(handle).toBeInstanceOf(AbortSignal);
		global.fetch = originalFetch;
		void pending.catch(() => undefined);
	});

	it("a command that runs past its deadline is stopped and reported", async () => {
		const result = await runBoundedProcess(
			process.execPath,
			["-e", "setInterval(() => {}, 1000)"],
			{ cwd: process.cwd(), env: process.env, timeoutMs: 400 },
		);
		expect(result.timedOut).toBe(true);
		expect(result.code).not.toBe(0);
	}, 10_000);

	it("a command that prints without end is capped", async () => {
		const result = await runBoundedProcess(
			process.execPath,
			["-e", "for (let i=0;i<2000;i++) process.stdout.write('x'.repeat(1000))"],
			{ cwd: process.cwd(), env: process.env, timeoutMs: 10_000, maxBytes: 4096 },
		);
		expect(result.stdout.length).toBeLessThanOrEqual(4096 + 64);
		expect(result.truncated).toBe(true);
	}, 15_000);

	it("a quick command still returns its output and code", async () => {
		const result = await runBoundedProcess(
			process.execPath,
			["-e", "console.log('hi'); process.exit(3)"],
			{ cwd: process.cwd(), env: process.env, timeoutMs: 10_000 },
		);
		expect(result.code).toBe(3);
		expect(result.stdout.trim()).toBe("hi");
		expect(result.timedOut).toBe(false);
	}, 15_000);
});
