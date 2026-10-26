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
		expect(notices.filter((n) => n?.kind === "provider_request_retries")).toEqual([]);
	});

	it("marks a failed turn's attempts as failed", async () => {
		const { notices } = await noticesFor([
			{
				type: "finish",
				reason: "error",
				error: "Provider returned error",
				errorRetryable: false,
				providerAttempts: { count: 6, intervalsMs: [2000, 4000, 8000, 16000, 32000] },
			},
		]);
		expect(notices.find((n) => n?.kind === "provider_request_retries")).toMatchObject({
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
