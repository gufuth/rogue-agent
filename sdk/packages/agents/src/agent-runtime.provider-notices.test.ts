// Rogue Agent (LIVE_APP_TESTS_6 bugs 5 and 11): the model layer's hidden
// retries and a provider content filter reach the host as status notices.
import type { AgentModel, AgentModelEvent } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { AgentRuntime } from "./index";

function modelOnce(events: AgentModelEvent[]): AgentModel {
	return {
		stream: async function* () {
			for (const e of events) yield e;
		},
	};
}

async function noticesFor(events: AgentModelEvent[]) {
	const runtime = new AgentRuntime({ model: modelOnce(events) });
	const notices: Array<Record<string, unknown> | undefined> = [];
	runtime.subscribe((event) => {
		if (event.type === "status-notice") notices.push(event.metadata);
	});
	const result = await runtime.run("hi");
	return { notices, result };
}

describe("provider notices", () => {
	it("reports a request the model layer sent more than once", async () => {
		const { notices, result } = await noticesFor([
			{ type: "text-delta", text: "ok" },
			{
				type: "finish",
				reason: "stop",
				providerAttempts: { count: 3, intervalsMs: [2000, 4000] },
			},
		]);
		expect(result.status).toBe("completed");
		expect(notices).toContainEqual({
			kind: "provider_request_retries",
			reason: "provider_request_retries",
			attempts: 3,
			intervalsMs: [2000, 4000],
			outcome: "recovered",
		});
	});

	it("says nothing when the request went out once", async () => {
		const { notices } = await noticesFor([
			{ type: "text-delta", text: "ok" },
			{ type: "finish", reason: "stop" },
		]);
		expect(
			notices.filter((n) => n?.kind === "provider_request_retries"),
		).toEqual([]);
	});

	it("marks a failed turn's attempts as failed", async () => {
		const { notices } = await noticesFor([
			{
				type: "finish",
				reason: "error",
				error: "Provider returned error",
				errorRetryable: false,
				providerAttempts: {
					count: 6,
					intervalsMs: [2000, 4000, 8000, 16000, 32000],
				},
			},
		]);
		expect(
			notices.find((n) => n?.kind === "provider_request_retries"),
		).toMatchObject({
			attempts: 6,
			outcome: "failed",
		});
	});

	it("labels a content-filter finish that still returned text", async () => {
		const { notices, result } = await noticesFor([
			{ type: "text-delta", text: "I can't help with that request." },
			{ type: "finish", reason: "content-filter" },
		]);
		expect(result.outputText).toBe("I can't help with that request.");
		expect(notices).toContainEqual({
			kind: "provider_content_filter",
			reason: "provider_content_filter",
		});
	});
});

describe("wave 20: the retry notice carries the cause", () => {
	it("copies cause: connection into the status notice, and nothing when it is absent", async () => {
		const model: AgentModel = {
			stream: async function* (request) {
				request.onProviderRetry?.({
					phase: "waiting",
					attempt: 2,
					maxAttempts: 6,
					delayMs: 2_000,
					cause: "connection",
				});
				request.onProviderRetry?.({
					phase: "waiting",
					attempt: 2,
					maxAttempts: 6,
					delayMs: 2_000,
				});
				yield { type: "text-delta", text: "ok" };
				yield { type: "finish", reason: "stop" };
			},
		};
		const runtime = new AgentRuntime({ model });
		const metas: Array<Record<string, unknown>> = [];
		runtime.subscribe((event) => {
			if (
				event.type === "status-notice" &&
				event.metadata?.kind === "provider_retry_wait"
			) {
				metas.push(event.metadata);
			}
		});
		await runtime.run("hi");
		expect(metas[0]?.cause).toBe("connection");
		expect(metas[1]).not.toHaveProperty("cause");
	});
});

describe("live provider retry notices", () => {
	it("relays the model layer's resend waits while the request runs", async () => {
		const model: AgentModel = {
			stream: async function* (request) {
				request.onProviderRetry?.({
					phase: "waiting",
					attempt: 3,
					maxAttempts: 6,
					delayMs: 4_000,
				});
				request.onProviderRetry?.({ phase: "waiting", delayMs: 812 });
				request.onProviderRetry?.({ phase: "recovered" });
				yield { type: "text-delta", text: "ok" };
				yield { type: "finish", reason: "stop" };
			},
		};
		const runtime = new AgentRuntime({ model });
		const notices: Array<{
			message: string;
			metadata?: Record<string, unknown>;
		}> = [];
		runtime.subscribe((event) => {
			if (
				event.type === "status-notice" &&
				event.metadata?.kind === "provider_retry_wait"
			) {
				notices.push({ message: event.message, metadata: event.metadata });
			}
		});
		const result = await runtime.run("hi");
		expect(result.status).toBe("completed");
		expect(notices.map((n) => n.metadata)).toEqual([
			{
				kind: "provider_retry_wait",
				reason: "provider_retry_wait",
				phase: "started",
				iteration: 1,
				attempt: 3,
				maxAttempts: 6,
				delayMs: 4_000,
			},
			{
				kind: "provider_retry_wait",
				reason: "provider_retry_wait",
				phase: "started",
				iteration: 1,
				delayMs: 812,
			},
			{
				kind: "provider_retry_wait",
				reason: "provider_retry_wait",
				phase: "finished",
				iteration: 1,
			},
		]);
		expect(notices[0]?.message).toBe(
			"provider request failed — retrying (attempt 3/6)",
		);
		expect(notices[1]?.message).toBe("provider request failed — retrying");
	});
});
