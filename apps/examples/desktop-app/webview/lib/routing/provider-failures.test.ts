// Deterministic tests for the LIVE_APP_TESTS_6 provider-failure fixes (bugs
// 4 to 12). Pure: no network, no React. The routing 404 and the in-stream
// Vertex error strings are the flattened finish.error texts recorded through
// verify/live/fault_proxy.mjs; nothing here reaches OpenRouter.
import { describe, expect, it } from "vitest";
import { describeRunFailure } from "../run-error";
import { classifyRoutingError } from "./error-taxonomy";
import { renderHandoffPrompt } from "./handoff";
import {
	describeAttempts,
	providerRetryRecoveredNote,
	readProviderSignal,
} from "./provider-signals";
import { decideRetry } from "./retry-policy";
import { createRoutingController } from "./routing-controller";
import { createMemoryRoutingStore, createRoutingLog } from "./routing-log";
import { DEFAULT_ROUTING_SETTINGS, type ModelRef } from "./types";

const KIMI: ModelRef = {
	providerId: "openrouter",
	modelId: "deepseek/deepseek-v4.1-flash",
	profileId: "kimi-main",
};

const ROUTING_404 =
	"No endpoints found for moonshotai/kimi-k2.5. Every candidate endpoint was removed during routing: Filter by Fallback removed atlas-cloud, siliconflow";
const VERTEX_IN_STREAM =
	"Publisher model projects/example/locations/us/publishers/moonshotai/models/kimi-k2.5 was not found or your project does not have access to it.";

function rig(autoTakeover = false) {
	const log = createRoutingLog({ store: createMemoryRoutingStore() });
	const controller = createRoutingController({
		log,
		settings: () => ({ ...DEFAULT_ROUTING_SETTINGS, autoTakeover }),
	});
	return { log, controller };
}

describe("error classification (bugs 6 and 7)", () => {
	it("the routing 404 is a provider routing failure, not a missing model", () => {
		const c = classifyRoutingError({ message: ROUTING_404, status: 404 });
		expect(c.kind).toBe("provider_routing");
	});

	it("a bare 'No endpoints found' still means the model is unavailable", () => {
		const c = classifyRoutingError({
			message: "No endpoints found for some/delisted-model.",
			status: 404,
		});
		expect(c.kind).toBe("model_not_found");
	});

	it("an error inside a 200 stream from the upstream provider is a provider failure", () => {
		const c = classifyRoutingError({ message: VERTEX_IN_STREAM });
		expect(c.kind).toBe("provider_unavailable");
		expect(c.transient).toBe(true);
	});

	it("plain words for both, with the raw text kept for Details", () => {
		const routed = describeRunFailure(`The run failed: ${ROUTING_404}`);
		expect(routed.message).toMatch(/provider settings/);
		expect(routed.message).toMatch(/still available/);
		expect(routed.details).toBe(ROUTING_404);
		const vertex = describeRunFailure(VERTEX_IN_STREAM);
		expect(vertex.message).toMatch(/failed on its side/);
		expect(vertex.message).not.toMatch(/Publisher model/);
		expect(vertex.details).toBe(VERTEX_IN_STREAM);
		expect(describeRunFailure("fetch failed").message).not.toMatch(
			/Nothing retries on its own/,
		);
	});
});

describe("controller (bugs 4, 5, 6, 7, 11, 12)", () => {
	it("bug 6: the routing 404 does not mark the model unavailable and offers another model", () => {
		const { controller, log } = rig();
		const plan = controller.handleFailure({
			sessionId: "s",
			current: KIMI,
			error: { message: ROUTING_404, status: 404 },
			toolsInFlight: false,
		});
		expect(log.events("s").some((e) => e.type === "model-unavailable")).toBe(
			false,
		);
		expect(plan.takeover.mode).toBe("offer");
	});

	it("LIVE_APP_TESTS_7 new bug 4: the routing 404 banner offers Try again, never on its own", () => {
		const { controller, log } = rig();
		const plan = controller.handleFailure({
			sessionId: "s",
			current: KIMI,
			error: { message: ROUTING_404, status: 404 },
			toolsInFlight: false,
		});
		expect(plan.retry?.action).toBe("retry");
		expect(plan.retry?.action === "retry" && plan.retry.automatic).toBe(false);
		expect(plan.headline).toContain("Try again");
		expect(plan.headline).toContain("Settings > Routing");
		expect(log.events("s").some((e) => e.type === "retry-offered")).toBe(true);
		// Still offered with automatic retry turned on: never resent by itself.
		const auto = decideRetry({
			error: classifyRoutingError({ message: ROUTING_404, status: 404 }),
			appAttempts: 3,
			cancelled: false,
			toolsInFlight: false,
			autoRetryEnabled: true,
		});
		expect(auto.action === "retry" && auto.automatic).toBe(false);
		// Stop still wins.
		expect(
			decideRetry({
				error: classifyRoutingError({ message: ROUTING_404, status: 404 }),
				appAttempts: 0,
				cancelled: true,
				toolsInFlight: false,
				autoRetryEnabled: false,
			}).action,
		).toBe("stop");
	});

	it("bug 7: an in-stream provider error offers both retry and another model", () => {
		const { controller } = rig();
		const plan = controller.handleFailure({
			sessionId: "s",
			current: KIMI,
			error: { message: VERTEX_IN_STREAM },
			toolsInFlight: false,
		});
		expect(plan.retry?.action).toBe("retry");
		expect(plan.takeover.mode).toBe("offer");
		expect(plan.takeover.candidates.length).toBeGreaterThan(0);
	});

	it("bug 4: provider failures are offered, never automatic, even with automatic takeover on", () => {
		const { controller, log } = rig(true);
		for (const message of [
			"503 Service Unavailable",
			"429 Too Many Requests",
			"fetch failed",
			ROUTING_404,
		]) {
			const plan = controller.handleFailure({
				sessionId: `s-${message}`,
				current: KIMI,
				error: { message },
				toolsInFlight: false,
			});
			expect(plan.takeover.mode).toBe("offer");
			expect(
				log.events(`s-${message}`).some((e) => e.type === "takeover"),
			).toBe(false);
		}
	});

	it("bug 5: the banner counts the SDK's attempts and never says nothing retried", () => {
		const { controller } = rig();
		const plan = controller.handleFailure({
			sessionId: "s",
			current: KIMI,
			error: { message: "503 Service Unavailable" },
			toolsInFlight: false,
			providerAttempts: { count: 6, intervalsMs: [2000, 4000, 8000, 16000, 32000] },
		});
		expect(plan.headline).toMatch(/already sent 6 times/);
		expect(plan.headline).not.toMatch(/Nothing retries on its own/);
	});

	it("bug 5: SDK retries are logged as automatic, with the count and spacing", () => {
		const { controller, log } = rig();
		controller.recordProviderAttempts(
			"s",
			KIMI,
			{ count: 3, intervalsMs: [2000, 4000] },
			"recovered",
		);
		const event = log.events("s").find((e) => e.type === "provider-retried");
		expect(event?.initiator).toBe("auto");
		expect(event?.notice).toBe(
			"The request was sent 3 times, about 2s and 4s apart. The last attempt worked.",
		);
		expect(
			controller.recordProviderAttempts("s", KIMI, { count: 1, intervalsMs: [] }, "recovered"),
		).toBeNull();
	});

	it("bug 11: a provider content filter gets its own event, separate from a decline", () => {
		const { controller, log } = rig();
		controller.recordProviderFiltered("s", KIMI);
		const event = log.events("s").find((e) => e.type === "provider-filtered");
		expect(event?.notice).toMatch(/content_filter/);
		expect(event?.notice).toMatch(/not the model's/);
	});

	it("bug 12: a takeover with no decline signal is logged as the user's choice", () => {
		const { controller, log } = rig();
		controller.handleDecline({ sessionId: "s", current: KIMI, signal: null });
		const offered = log.events("s").find((e) => e.type === "takeover-offered");
		expect(offered?.reason).toBe("manual");
		// LIVE_APP_TESTS_7 new bug 6: after a neutral answer the log text must
		// not claim the model may have declined.
		expect(offered?.notice).not.toMatch(/declin|refus|cannot tell/i);
		const structural = rig();
		structural.controller.handleDecline({
			sessionId: "s",
			current: KIMI,
			signal: "provider_filter",
		});
		expect(
			structural.log.events("s").find((e) => e.type === "takeover-offered")
				?.reason,
		).toBe("model_declined");
	});

	it("bug 12: the manual handoff text says neither declined nor blocked", () => {
		const { controller } = rig();
		const result = controller.beginTakeover({
			sessionId: "s",
			from: KIMI,
			to: {
				providerId: "openrouter",
				modelId: "qwen/qwen3-coder-next",
				profileId: "qwen-coder",
			},
			reason: "manual",
			initiator: "user",
			handoff: {
				messages: [
					{ id: "u1", role: "user", content: "Add a retry button" },
					{ id: "a1", role: "assistant", content: "Here is the plan." },
				],
				workspaceRoot: "C:\\work\\app",
				cwd: "C:\\work\\app",
				authority: { autoApproveTools: false, mode: "act" },
			},
		});
		expect(result.allowed).toBe(true);
		if (result.allowed) {
			expect(result.prompt).not.toMatch(/declined|blocked/i);
		}
		expect(typeof renderHandoffPrompt).toBe("function");
	});
});

describe("retry wording and provider signals", () => {
	it("no retry message says nothing retries on its own", () => {
		const error = classifyRoutingError({ message: "503 Service Unavailable" });
		for (const autoRetryEnabled of [false, true]) {
			const d = decideRetry({
				error,
				appAttempts: 0,
				cancelled: false,
				toolsInFlight: false,
				autoRetryEnabled,
			});
			expect(d.message).not.toMatch(/Nothing retries on its own/);
		}
	});

	it("reads the runtime's notice metadata", () => {
		expect(
			readProviderSignal({
				kind: "provider_request_retries",
				attempts: 6,
				intervalsMs: [2000, 4000],
				outcome: "failed",
			}),
		).toEqual({
			kind: "retries",
			attempts: 6,
			intervalsMs: [2000, 4000],
			outcome: "failed",
		});
		expect(readProviderSignal({ kind: "provider_content_filter" })).toEqual({
			kind: "content_filter",
		});
		expect(
			readProviderSignal({ kind: "provider_request_retries", attempts: 1 }),
		).toBeNull();
		expect(readProviderSignal({ hubReconnect: "started" })).toBeNull();
		expect(readProviderSignal(undefined)).toBeNull();
	});

	it("describes attempts in plain words", () => {
		expect(describeAttempts(2, [2000])).toBe(
			"The request was sent 2 times, 2s apart.",
		);
		expect(describeAttempts(6, [2000, 4000, 8000, 16000, 32000])).toBe(
			"The request was sent 6 times, about 2s, 4s, 8s, 16s and 32s apart.",
		);
		expect(describeAttempts(1, [])).toBe("");
	});

	it("leaves a short plain note after an automatic retry went through", () => {
		expect(providerRetryRecoveredNote(2)).toBe(
			"The AI service is busy, retried automatically. It went through on the 2nd try.",
		);
		expect(providerRetryRecoveredNote(3)).toContain("3rd try");
		expect(providerRetryRecoveredNote(6)).toContain("6th try");
		expect(providerRetryRecoveredNote(11)).toContain("11th try");
		expect(providerRetryRecoveredNote(21)).toContain("21st try");
	});
});
