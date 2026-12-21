/**
 * Routing core tests (MODEL_ENGINE_DIRECTIVE tests 9-19).
 *
 * Everything here is deterministic and offline. Fixtures labelled MOCK are
 * invented to look like provider errors; none of this talks to OpenRouter, so
 * nothing in this file verifies live behavior.
 */
import { describe, expect, it } from "vitest";
import { classifyRoutingError } from "./error-taxonomy";
import {
	appNotePromptKind,
	buildHandoffPackage,
	HANDOFF_LIMITS,
	RETRY_CONTINUATION_PROMPT,
	renderHandoffPrompt,
} from "./handoff";
import { redactDeep, redactSecrets } from "./redact";
import {
	decideRetry,
	MAX_APP_RETRIES,
	RETRY_BUTTON_LABEL,
} from "./retry-policy";
import { createRoutingController } from "./routing-controller";
import { createMemoryRoutingStore, createRoutingLog } from "./routing-log";
import { parseRoutingSettings, toOpenRouterRouting } from "./routing-settings";
import { createSpendLedger, localDay } from "./spend-ledger";
import { detectStall } from "./stall";
import { candidatesFor, decideTakeover } from "./takeover";
import {
	DEFAULT_ROUTING_SETTINGS,
	type ModelRef,
	type RoutingSettings,
} from "./types";

const KIMI: ModelRef = {
	providerId: "openrouter",
	modelId: "deepseek/deepseek-v4.1-flash",
	profileId: "kimi-main",
};
const QWEN: ModelRef = {
	providerId: "openrouter",
	modelId: "qwen/qwen3-coder-next",
	profileId: "qwen-coder",
};
const FAKE_KEY = ["sk-or-v1", "0123456789abcdef0123456789abcdef"].join("-");

function rig(overrides: Partial<RoutingSettings> = {}) {
	const store = createMemoryRoutingStore();
	const log = createRoutingLog({ store });
	let settings: RoutingSettings = { ...DEFAULT_ROUTING_SETTINGS, ...overrides };
	const controller = createRoutingController({ log, settings: () => settings });
	return {
		store,
		log,
		controller,
		setSettings: (next: Partial<RoutingSettings>) => {
			settings = { ...settings, ...next };
		},
	};
}

const types = (events: { type: string }[]) => events.map((e) => e.type);

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
	};
}

describe("settings defaults", () => {
	it("starts with $20/day, $50 key budget, and every automatic switch off", () => {
		const s = parseRoutingSettings(null);
		expect(s.dailySpendLimitUsd).toBe(20);
		expect(s.totalBudgetUsd).toBe(50);
		expect(s.autoTakeover).toBe(false);
		expect(s.autoRetryTransient).toBe(false);
		expect(s.provider.allowFallbacks).toBe(true);
	});

	it("keeps an explicit no-cap choice and rejects nonsense values", () => {
		expect(
			parseRoutingSettings({ dailySpendLimitUsd: null }).dailySpendLimitUsd,
		).toBeNull();
		expect(
			parseRoutingSettings({ dailySpendLimitUsd: -3 }).dailySpendLimitUsd,
		).toBeNull();
		expect(
			parseRoutingSettings({ dailySpendLimitUsd: 5 }).dailySpendLimitUsd,
		).toBe(5);
		expect(parseRoutingSettings({}).dailySpendLimitUsd).toBe(20);
		expect(parseRoutingSettings({ autoTakeover: "yes" }).autoTakeover).toBe(
			false,
		);
	});

	it("always allows same-model fallbacks by default and adds what the user set", () => {
		expect(toOpenRouterRouting(DEFAULT_ROUTING_SETTINGS)).toEqual({
			allowFallbacks: true,
		});
		expect(
			toOpenRouterRouting(
				parseRoutingSettings({
					provider: { order: ["siliconflow", "atlas-cloud"], dataCollection: "deny" },
				}),
			),
		).toEqual({
			allowFallbacks: true,
			dataCollection: "deny",
			order: ["siliconflow", "atlas-cloud"],
		});
		const s = parseRoutingSettings({
			provider: {
				dataCollection: "deny",
				ignore: ["BadHost"],
				allowFallbacks: false,
			},
		});
		expect(toOpenRouterRouting(s)).toEqual({
			allowFallbacks: false,
			dataCollection: "deny",
			ignore: ["BadHost"],
		});
	});
});

describe("error taxonomy", () => {
	it("separates auth, credit, rate limit, provider, network, model, context", () => {
		const kind = (message: string, status?: number) =>
			classifyRoutingError({ message, status }).kind;
		expect(kind("401 No auth credentials found")).toBe("auth");
		// OpenRouter's reply to an unknown key, as the app saw it in Build 24.
		expect(kind("User not found.")).toBe("auth");
		expect(kind("Insufficient credits. Add more", 402)).toBe(
			"insufficient_credit",
		);
		expect(kind("Too many requests", 429)).toBe("rate_limit");
		expect(kind("Provider returned error", 502)).toBe("provider_unavailable");
		expect(kind("fetch failed: ECONNRESET")).toBe("network");
		expect(kind("No endpoints found for moonshotai/kimi-k2.5", 404)).toBe(
			"model_not_found",
		);
		expect(kind("maximum context length is 131072 tokens", 400)).toBe(
			"context_overflow",
		);
		expect(
			classifyRoutingError({
				message:
					"Cannot connect to API: Unable to connect. Is the computer able to access the url?: TypeError: Unable to connect. Is the computer able to access the url? (ConnectionRefused)",
				providerId: "strata",
			}).kind,
		).toBe("local_server_offline");
		expect(
			classifyRoutingError({
				message:
					"Cannot connect to API: Unable to connect. Is the computer able to access the url? (ConnectionRefused)",
				providerId: "lmstudio",
			}).kind,
		).toBe("local_server_offline");
		expect(
			kind(
				"Stopped because thinking exceeded the local reasoning budget without producing an answer.",
			),
		).toBe("reasoning_budget");
		expect(
			kind("Stopped because the model repeated itself while thinking."),
		).toBe("reasoning_budget");
	});

	it("reads Retry-After from headers", () => {
		const c = classifyRoutingError({
			message: "rate limited",
			status: 429,
			headers: { "Retry-After": "7" },
		});
		expect(c.retryAfterMs).toBe(7000);
		expect(c.transient).toBe(true);
	});

	it("calls a provider moderation block a provider filter, not auth and not a model refusal", () => {
		const c = classifyRoutingError({
			message: "403 Your input was flagged by moderation",
			status: 403,
		});
		expect(c.kind).toBe("provider_filtered");
		expect(
			classifyRoutingError({ message: "", finishReason: "content-filter" })
				.kind,
		).toBe("provider_filtered");
	});

	it("says it is unsure instead of guessing", () => {
		const c = classifyRoutingError({ message: "something odd happened" });
		expect(c.kind).toBe("unknown");
		expect(c.uncertain).toBe(true);
	});

	it("never puts a key in the message it keeps", () => {
		const c = classifyRoutingError({
			message: `401 Unauthorized Authorization: Bearer ${FAKE_KEY}`,
			status: 401,
		});
		expect(c.safeMessage).not.toContain(FAKE_KEY);
	});
});

describe("retry policy (case A)", () => {
	const transient = classifyRoutingError({
		message: "bad gateway",
		status: 502,
	});
	const base = {
		appAttempts: 0,
		cancelled: false,
		toolsInFlight: false,
		autoRetryEnabled: false,
	};

	it("retries a transient error at most once on the same model, never multiplying", () => {
		const first = decideRetry({ ...base, error: transient });
		expect(first.action).toBe("retry");
		if (first.action === "retry") {
			expect(first.sameModel).toBe(true);
			expect(first.automatic).toBe(false);
		}
		const second = decideRetry({
			...base,
			error: transient,
			appAttempts: MAX_APP_RETRIES,
		});
		expect(second.action).toBe("stop");
	});

	it("only promises a timed retry when automatic retry is on", () => {
		const off = decideRetry({ ...base, error: transient });
		const on = decideRetry({
			...base,
			error: transient,
			autoRetryEnabled: true,
		});
		expect(off.action === "retry" && off.automatic).toBe(false);
		expect(off.message).not.toMatch(/One more attempt/);
		expect(off.message).toContain(RETRY_BUTTON_LABEL);
		expect(on.action === "retry" && on.automatic).toBe(true);
		expect(on.message).toMatch(
			/One more automatic attempt on the same model in about 2s/,
		);
		expect(off.message).not.toMatch(/Nothing retries on its own/);
	});

	it("honors Retry-After and refuses to auto-wait past the limit", () => {
		const slow = classifyRoutingError({
			message: "rate limited",
			status: 429,
			headers: { "retry-after": "300" },
		});
		const d = decideRetry({ ...base, error: slow, autoRetryEnabled: true });
		expect(d.action).toBe("retry");
		if (d.action === "retry") {
			expect(d.delayMs).toBeGreaterThanOrEqual(300_000);
			expect(d.automatic).toBe(false);
		}
		const soon = classifyRoutingError({
			message: "rate limited",
			status: 429,
			headers: { "retry-after": "5" },
		});
		const s = decideRetry({ ...base, error: soon, autoRetryEnabled: true });
		if (s.action === "retry") {
			expect(s.delayMs).toBeGreaterThanOrEqual(5000);
			expect(s.automatic).toBe(true);
		}
	});

	it("gives an actionable stop for auth and credit, with no retry", () => {
		for (const [message, status] of [
			["Unauthorized", 401],
			["Insufficient credits", 402],
		] as const) {
			const d = decideRetry({
				...base,
				error: classifyRoutingError({ message, status }),
			});
			expect(d.action).toBe("stop");
			if (d.action === "stop") {
				expect(d.actionable).toBe(true);
				expect(d.message).toMatch(/Not retried/);
			}
		}
	});

	it("never retries while a tool outcome is unknown", () => {
		const d = decideRetry({ ...base, error: transient, toolsInFlight: true });
		expect(d.action).toBe("stop");
	});
});

describe("insufficient credit does not loop (test: no endless retries)", () => {
	it("five consecutive 402s produce five stops and zero retries", async () => {
		const { controller, store, log } = rig();
		controller.beginRequest("s1", "build the thing");
		for (let i = 0; i < 5; i++) {
			const plan = controller.handleFailure({
				sessionId: "s1",
				current: KIMI,
				error: { message: "Insufficient credits", status: 402 },
				toolsInFlight: false,
			});
			expect(plan.retry?.action).toBe("stop");
			expect(plan.takeover.mode).toBe("none");
		}
		await log.flush();
		const events = store.dump().s1 ?? [];
		expect(types(events)).not.toContain("retry-started");
		expect(types(events)).not.toContain("retry-offered");
	});
});

describe("takeover decisions (case B and C)", () => {
	const ctx = {
		reason: "poor_progress" as const,
		currentModelId: KIMI.modelId,
		autoTakeover: false,
		cancelled: false,
		spendLimitReached: false,
		structuralSignal: false,
		autoTakeoversForRequest: 0,
	};

	it("offers, and does not switch, when auto takeover is off (the default)", () => {
		const d = decideTakeover(ctx);
		expect(d.mode).toBe("offer");
		expect(d.candidates[0]?.openRouterModelId).toBe("qwen/qwen3-coder-next");
		expect(d.candidates).toHaveLength(1);
	});

	it("auto switches once per request when enabled, then falls back to an offer", () => {
		expect(decideTakeover({ ...ctx, autoTakeover: true }).mode).toBe("auto");
		expect(
			decideTakeover({ ...ctx, autoTakeover: true, autoTakeoversForRequest: 1 })
				.mode,
		).toBe("offer");
	});

	it("never auto-switches on an unstructured decline or an infrastructure error", () => {
		expect(
			decideTakeover({ ...ctx, reason: "model_declined", autoTakeover: true })
				.mode,
		).toBe("offer");
		expect(
			decideTakeover({
				...ctx,
				reason: "model_declined",
				autoTakeover: true,
				structuralSignal: true,
			}).mode,
		).toBe("auto");
		expect(
			decideTakeover({ ...ctx, reason: "infra_failure", autoTakeover: true })
				.mode,
		).toBe("offer");
	});

	it("skips a model already tried for the same request and one marked unavailable", () => {
		const names = candidatesFor({
			currentModelId: KIMI.modelId,
			triedModelIds: ["qwen/qwen3-coder-next"],
		}).map((p) => p.openRouterModelId);
		expect(names).toEqual([]);
		// From the coder, the manual takeover target is DeepSeek Flash.
		expect(
			candidatesFor({ currentModelId: "qwen/qwen3-coder-next" }).map(
				(p) => p.openRouterModelId,
			),
		).toEqual(["deepseek/deepseek-v4.1-flash"]);
		const none = decideTakeover({
			...ctx,
			triedModelIds: ["qwen/qwen3-coder-next"],
		});
		expect(none.mode).toBe("none");
		expect(none.notice).toMatch(/No other model is left/);
	});

	it("does nothing after Stop", () => {
		expect(
			decideTakeover({ ...ctx, cancelled: true, autoTakeover: true }).mode,
		).toBe("none");
	});
});

describe("takeover is visible, recorded, and survives a restart", () => {
	const handoff = {
		messages: [
			{
				id: "u1",
				role: "user",
				content: "Add a retry button to the settings page",
			},
		],
		workspaceRoot: "C:\\work\\app",
		authority: { autoApproveTools: false, mode: "act" as const },
	};

	it("records previous/next/reason/initiator/time/request id", async () => {
		const { controller, log, store } = rig();
		const requestId = controller.beginRequest("s1", "Add a retry button");
		const res = controller.beginTakeover({
			sessionId: "s1",
			from: KIMI,
			to: QWEN,
			reason: "manual",
			initiator: "user",
			usage: { costUsd: 0.42, costKind: "estimated" },
			handoff,
		});
		expect(res.allowed).toBe(true);
		await log.flush();
		const [event] = (store.dump().s1 ?? []).filter(
			(e) => e.type === "takeover",
		);
		expect(event).toMatchObject({
			previous: { modelId: KIMI.modelId },
			next: { modelId: QWEN.modelId },
			reason: "manual",
			initiator: "user",
			requestId,
			usage: { costUsd: 0.42, costKind: "estimated" },
		});
		expect(Date.parse(event?.at ?? "")).not.toBeNaN();
		expect(event?.notice).toMatch(/Continuing with qwen\/qwen3-coder/);
	});

	it("reloads the same events from the store after a restart", async () => {
		const { controller, log, store } = rig();
		controller.beginRequest("s1", "go");
		controller.beginTakeover({
			sessionId: "s1",
			from: KIMI,
			to: QWEN,
			reason: "manual",
			initiator: "user",
			handoff,
		});
		await log.flush();
		// New log + new controller over the same durable store = a restart.
		const reborn = createRoutingLog({ store });
		const loaded = await reborn.hydrate("s1");
		expect(types(loaded)).toContain("takeover");
		expect(loaded.find((e) => e.type === "takeover")?.next?.modelId).toBe(
			QWEN.modelId,
		);
	});

	it("blocks a second automatic switch for the same request and logs why", async () => {
		const { controller, store, log } = rig({ autoTakeover: true });
		controller.beginRequest("s1", "same request");
		const args = {
			sessionId: "s1",
			from: KIMI,
			to: QWEN,
			reason: "poor_progress" as const,
			initiator: "auto" as const,
			handoff,
		};
		expect(controller.beginTakeover(args).allowed).toBe(true);
		const second = controller.beginTakeover({ ...args, from: QWEN, to: KIMI });
		expect(second).toEqual({ allowed: false, why: "auto-limit" });
		await log.flush();
		expect(types(store.dump().s1 ?? [])).toContain("takeover-blocked");
	});
});

describe("handoff package", () => {
	it("LIVE_APP_TESTS_7 new bug 7: a second Continue does not nest the first handoff note", () => {
		const first = renderHandoffPrompt(
			buildHandoffPackage({
				messages: [
					{ id: "u1", role: "user", content: "Port the parser to TypeScript" },
					{ id: "a1", role: "assistant", content: "Done." },
				],
				from: KIMI,
				to: QWEN,
				reason: "manual",
				workspaceRoot: "C:\work",
				cwd: "C:\work",
				authority: { autoApproveTools: false, mode: "act" },
			}),
		);
		expect(appNotePromptKind(first)).toBe("handoff");
		const second = buildHandoffPackage({
			messages: [
				{ id: "u1", role: "user", content: "Port the parser to TypeScript" },
				{ id: "a1", role: "assistant", content: "Done." },
				{ id: "h1", role: "user", content: first },
				{ id: "r1", role: "user", content: RETRY_CONTINUATION_PROMPT },
				{ id: "a2", role: "assistant", content: "Still done." },
			],
			from: QWEN,
			to: KIMI,
			reason: "manual",
			workspaceRoot: "C:\work",
			cwd: "C:\work",
			authority: { autoApproveTools: false, mode: "act" },
		});
		expect(second.objective).toBe("Port the parser to TypeScript");
		expect(second.objective).not.toContain("Latest request");
		expect(second.objective).not.toContain("taking over");
		expect(second.userInstructions).toEqual(["Port the parser to TypeScript"]);
		const prompt = renderHandoffPrompt(second);
		expect(prompt.match(/You are taking over this session/g)).toHaveLength(1);
	});

	it("tells the app's own notes apart from what the user typed", () => {
		expect(appNotePromptKind(RETRY_CONTINUATION_PROMPT)).toBe("retry");
		expect(appNotePromptKind("Port the parser")).toBeNull();
		expect(
			appNotePromptKind("Please, you are taking over this session from me"),
		).toBeNull();
	});

	const toolMsg = (id: string, payload: object, extra: object = {}) => ({
		id,
		role: "tool",
		content: JSON.stringify(payload),
		meta: { toolCallId: id, ...extra },
	});

	it("keeps objective and workspace, and never carries reasoning", () => {
		const pkg = buildHandoffPackage({
			messages: [
				{ id: "u1", role: "user", content: "Port the parser to TypeScript" },
				{ id: "a1", role: "assistant", content: "Started with lexer.ts" },
			],
			from: KIMI,
			to: QWEN,
			reason: "manual",
			workspaceRoot: "C:\\work\\app",
			cwd: "C:\\work\\app\\src",
			authority: { autoApproveTools: false, mode: "act" },
		});
		expect(pkg.objective).toContain("Port the parser");
		expect(pkg.workspace).toEqual({
			root: "C:\\work\\app",
			cwd: "C:\\work\\app\\src",
		});
		expect(pkg.implementationState).toContain("lexer.ts");
		expect(pkg.reasoningIncluded).toBe(false);
		const prompt = renderHandoffPrompt(pkg);
		expect(prompt).toMatch(/re-read the files/i);
		expect(prompt).toContain("Port the parser");
	});

	it("flags a tool call with no recorded outcome so it is checked, not repeated", () => {
		const pkg = buildHandoffPackage({
			messages: [
				{ id: "u1", role: "user", content: "Install deps and run tests" },
				toolMsg("t1", {
					toolName: "run_commands",
					input: { command: "npm install" },
					result: "ok",
				}),
				// Started, never reported finished: outcome unknown.
				toolMsg("t2", {
					toolName: "run_commands",
					input: { command: "npm test" },
				}),
			],
			from: KIMI,
			to: QWEN,
			reason: "infra_failure",
			workspaceRoot: "C:\\work\\app",
			authority: { autoApproveTools: false, mode: "act" },
		});
		const byId = Object.fromEntries(
			pkg.completedActions.map((a) => [a.id, a.status]),
		);
		expect(byId).toEqual({ t1: "completed", t2: "unknown_outcome" });
		expect(pkg.notices.join(" ")).toMatch(/outcome is unknown/);
		expect(renderHandoffPrompt(pkg)).toMatch(
			/Do not repeat actions marked completed/,
		);
	});

	it("keeps one entry when a call's start and end both exist", () => {
		const pkg = buildHandoffPackage({
			messages: [
				{ id: "u1", role: "user", content: "edit" },
				toolMsg("t1", { toolName: "edit_file", input: { path: "a.ts" } }),
				toolMsg("t1", {
					toolName: "edit_file",
					input: { path: "a.ts" },
					result: "done",
				}),
			],
			from: KIMI,
			to: QWEN,
			reason: "manual",
			workspaceRoot: "w",
			authority: { autoApproveTools: false, mode: "act" },
		});
		expect(pkg.completedActions).toHaveLength(1);
		expect(pkg.completedActions[0]?.status).toBe("completed");
		expect(pkg.changedFiles).toEqual(["a.ts"]);
	});

	it("redacts credentials from the package and the prompt", () => {
		const pkg = buildHandoffPackage({
			messages: [
				{
					id: "u1",
					role: "user",
					content: `use key ${FAKE_KEY} and Authorization: Bearer abcdefghijklmnop`,
				},
				{ id: "e1", role: "error", content: `401 api_key=${FAKE_KEY}` },
			],
			from: KIMI,
			to: QWEN,
			reason: "manual",
			workspaceRoot: "w",
			authority: { autoApproveTools: false, mode: "act" },
		});
		const everything = JSON.stringify(pkg) + renderHandoffPrompt(pkg);
		expect(everything).not.toContain(FAKE_KEY);
		expect(everything).not.toContain("abcdefghijklmnop");
	});

	it("drops images for a text-only target and says so", () => {
		const pkg = buildHandoffPackage({
			messages: [
				{ id: "u1", role: "user", content: "look at this", images: [{}, {}] },
			],
			from: KIMI,
			to: QWEN,
			reason: "manual",
			workspaceRoot: "w",
			authority: { autoApproveTools: false, mode: "act" },
			targetAcceptsImages: false,
		});
		expect(pkg.droppedImages).toBe(2);
		expect(pkg.notices.join(" ")).toMatch(/2 images/);
		// Unknown support is not treated as unsupported.
		const unknown = buildHandoffPackage({
			messages: [{ id: "u1", role: "user", content: "x", images: [{}] }],
			from: KIMI,
			to: QWEN,
			reason: "manual",
			workspaceRoot: "w",
			authority: { autoApproveTools: false, mode: "act" },
		});
		expect(unknown.droppedImages).toBe(0);
	});

	it("stays inside its size limits on a huge session", () => {
		const messages = Array.from({ length: 400 }, (_, i) => ({
			id: `m${i}`,
			role: i % 2 ? "assistant" : "user",
			content: "x".repeat(5000),
		}));
		const pkg = buildHandoffPackage({
			messages,
			from: KIMI,
			to: QWEN,
			reason: "manual",
			workspaceRoot: "w",
			authority: { autoApproveTools: false, mode: "act" },
		});
		expect(pkg.userInstructions.length).toBeLessThanOrEqual(
			HANDOFF_LIMITS.instructions,
		);
		expect(renderHandoffPrompt(pkg).length).toBeLessThanOrEqual(
			HANDOFF_LIMITS.totalPromptChars,
		);
	});

	it("has a same-model continuation prompt that forbids repeating actions", () => {
		expect(RETRY_CONTINUATION_PROMPT).toMatch(/Do not repeat actions/);
	});
});

describe("Stop blocks retries and fallback (cancel)", () => {
	it("after Stop: no retry, no takeover, and the block is logged", async () => {
		const { controller, store, log } = rig({
			autoTakeover: true,
			autoRetryTransient: true,
		});
		controller.beginRequest("s1", "long task");
		controller.cancel("s1", KIMI);
		expect(controller.isCancelled("s1")).toBe(true);
		const plan = controller.handleFailure({
			sessionId: "s1",
			current: KIMI,
			error: { message: "bad gateway", status: 502 },
			toolsInFlight: false,
		});
		expect(plan.retry?.action).toBe("stop");
		expect(plan.takeover.mode).toBe("none");
		expect(controller.recordRetryStarted("s1", KIMI, "system")).toEqual({
			allowed: false,
		});
		const auto = controller.beginTakeover({
			sessionId: "s1",
			from: KIMI,
			to: QWEN,
			reason: "infra_failure",
			initiator: "auto",
			handoff: {
				messages: [],
				workspaceRoot: "w",
				authority: { autoApproveTools: false, mode: "act" },
			},
		});
		expect(auto).toEqual({ allowed: false, why: "cancelled" });
		await log.flush();
		const seen = types(store.dump().s1 ?? []);
		expect(seen).toContain("cancelled");
		expect(seen).toContain("takeover-blocked");
		expect(seen).not.toContain("takeover");
		expect(seen).not.toContain("retry-started");
	});

	it("a new user send clears the stop; a manual takeover is the user's own act", () => {
		const { controller } = rig();
		controller.beginRequest("s1", "first");
		controller.cancel("s1", KIMI);
		controller.beginRequest("s1", "second");
		expect(controller.isCancelled("s1")).toBe(false);
		controller.cancel("s1", KIMI);
		const manual = controller.beginTakeover({
			sessionId: "s1",
			from: KIMI,
			to: QWEN,
			reason: "manual",
			initiator: "user",
			handoff: {
				messages: [],
				workspaceRoot: "w",
				authority: { autoApproveTools: false, mode: "act" },
			},
		});
		expect(manual.allowed).toBe(true);
	});
});

describe("no unapproved substitution", () => {
	it("marks an unavailable model, reports it, and never replaces it on its own", async () => {
		const { controller, store, log } = rig({ autoTakeover: true });
		controller.beginRequest("s1", "go");
		const plan = controller.handleFailure({
			sessionId: "s1",
			current: KIMI,
			error: {
				message: "No endpoints found for moonshotai/kimi-k2.5",
				status: 404,
			},
			toolsInFlight: false,
		});
		expect(plan.classified.kind).toBe("model_not_found");
		// Auto is on, yet only an offer comes back: unavailable is never auto.
		expect(plan.takeover.mode).toBe("offer");
		expect(controller.unavailableModels("s1")).toEqual([KIMI.modelId]);
		await log.flush();
		const events = store.dump().s1 ?? [];
		expect(types(events)).toContain("model-unavailable");
		expect(events.find((e) => e.type === "model-unavailable")?.notice).toMatch(
			/not replaced automatically/,
		);
		expect(types(events)).not.toContain("takeover");
	});

	it("only ever offers the three registered OpenRouter model ids", () => {
		const ids = new Set([
			"deepseek/deepseek-v4.1-flash",
			"qwen/qwen3-coder-next",
		]);
		for (const current of ids) {
			for (const c of candidatesFor({ currentModelId: current })) {
				expect(ids.has(c.openRouterModelId)).toBe(true);
				expect(c.openRouterModelId).not.toBe(current);
			}
		}
	});

	it("separates a provider filter from a model refusal, and stays neutral without a signal", () => {
		const { controller } = rig({ autoTakeover: true });
		controller.beginRequest("s1", "go");
		const filtered = controller.handleFailure({
			sessionId: "s1",
			current: KIMI,
			error: { message: "", finishReason: "content-filter" },
			toolsInFlight: false,
		});
		expect(filtered.classified.kind).toBe("provider_filtered");
		expect(filtered.takeover.mode).toBe("auto");
		const manualOnly = rig({ autoTakeover: true });
		manualOnly.controller.beginRequest("s2", "go");
		const unsure = manualOnly.controller.handleDecline({
			sessionId: "s2",
			current: KIMI,
			signal: null,
		});
		expect(unsure.mode).toBe("offer");
		// Nothing structural said it declined: the notice does not guess one.
		expect(unsure.notice).not.toMatch(/declin|refus|cannot tell/i);
		expect(unsure.notice).toMatch(/^You can continue with /);
	});
});

describe("malformed tool arguments and stalls are bounded (case B)", () => {
	it("first malformed call is recoverable; the second becomes a poor-progress offer", () => {
		const { controller } = rig();
		controller.beginRequest("s1", "go");
		const fail = () =>
			controller.handleFailure({
				sessionId: "s1",
				current: KIMI,
				error: {
					message:
						"Tool call rejected before execution: invalid input for tool edit_file",
				},
				toolsInFlight: false,
			});
		const first = fail();
		expect(first.classified.kind).toBe("malformed_tool_args");
		expect(first.takeover.mode).toBe("none");
		expect(first.headline).toMatch(/nothing was run/);
		expect(fail().takeover.mode).toBe("offer");
	});

	it("detects the same tool failing the same way three times, and nothing less", () => {
		const fail = (n: number) => ({
			role: "tool",
			content: "",
			meta: {
				toolName: "edit_file",
				toolOutput: `Error: ENOENT no such file 'src/a.ts' (attempt ${n})`,
			},
		});
		expect(detectStall([fail(1), fail(2)]).stalled).toBe(false);
		const v = detectStall([fail(1), fail(2), fail(3)]);
		expect(v.stalled).toBe(true);
		const ok = {
			role: "tool",
			content: "",
			meta: { toolName: "edit_file", toolOutput: "ok" },
		};
		expect(detectStall([fail(1), fail(2), ok, fail(3)]).stalled).toBe(false);
		const other = {
			role: "tool",
			content: "",
			meta: { toolName: "read_file", toolOutput: "Error: ENOENT" },
		};
		expect(detectStall([fail(1), other, fail(2), other, fail(3)]).stalled).toBe(
			false,
		);
	});
});

describe("context overflow and modality", () => {
	it("does not retry a context overflow and offers the user a way forward", () => {
		const { controller } = rig();
		controller.beginRequest("s1", "go");
		const plan = controller.handleFailure({
			sessionId: "s1",
			current: KIMI,
			error: {
				message: "maximum context length is 131072 tokens, requested 200000",
				status: 400,
			},
			toolsInFlight: false,
		});
		expect(plan.classified.kind).toBe("context_overflow");
		expect(plan.retry?.action).toBeUndefined();
		expect(plan.takeover.mode).toBe("none");
		expect(plan.headline).toMatch(/too large/);
	});
});

describe("plain failure banners (Build 25)", () => {
	const fail = (message: string, status?: number) => {
		const { controller } = rig();
		controller.beginRequest("s1", "go");
		return controller.handleFailure({
			sessionId: "s1",
			current: KIMI,
			error: { message, ...(status !== undefined ? { status } : {}) },
			toolsInFlight: false,
		});
	};
	it("reads a bare 'Internal Server Error' as a provider outage, raw text only in details", () => {
		const plan = fail("The run failed: Internal Server Error (injected)");
		expect(plan.classified.kind).toBe("provider_unavailable");
		expect(plan.headline).not.toMatch(/Internal Server Error/);
		expect(plan.details).toMatch(/Internal Server Error/);
	});
	it("never puts unidentified provider text in the headline", () => {
		const plan = fail("weird upstream thing xyz");
		expect(plan.classified.kind).toBe("unknown");
		expect(plan.headline).not.toContain("xyz");
		expect(plan.details).toContain("xyz");
	});
	it("shows only the plain key wording for an unknown key", () => {
		const plan = fail("User not found.", 401);
		expect(plan.classified.kind).toBe("auth");
		expect(plan.headline).toMatch(/rejected the API key/);
		expect(plan.details).toBeUndefined();
	});
	it("treats the already-reworded key text as a key problem (live path, no status)", () => {
		// Exact text the installed Build 25 app handed the routing engine for an
		// unknown key (fault proxy 'badkey'): formatRunError output, no status.
		const plan = fail(
			"The run failed: the provider did not accept the API key. Check your model connection in Settings → Providers, then try again.",
		);
		expect(plan.classified.kind).toBe("auth");
		expect(plan.headline).toMatch(/rejected the API key/);
		expect(plan.headline).not.toMatch(/could not identify/);
		expect(plan.details).toBeUndefined();
	});
});

describe("credentials never reach logs", () => {
	it("redacts keys from events before they are stored", async () => {
		const { controller, log, store } = rig();
		controller.beginRequest("s1", "go");
		controller.handleFailure({
			sessionId: "s1",
			current: KIMI,
			error: {
				message: `401 Unauthorized. Authorization: Bearer ${FAKE_KEY} api_key="${FAKE_KEY}"`,
				status: 401,
			},
			toolsInFlight: false,
		});
		log.append({
			type: "error-classified",
			sessionId: "s1",
			requestId: "r",
			previous: null,
			next: null,
			reason: "infra_failure",
			initiator: "system",
			error: { kind: "unknown", message: `token ${FAKE_KEY}` },
			notice: `leaked ${FAKE_KEY}`,
		});
		await log.flush();
		const dump = JSON.stringify(store.dump());
		expect(dump).not.toContain(FAKE_KEY);
		expect(dump).toContain("[REDACTED]");
	});

	it("redactDeep blanks values under secret-looking keys", () => {
		expect(redactDeep({ apiKey: "hunter22", note: `k ${FAKE_KEY}` })).toEqual({
			apiKey: "[REDACTED]",
			note: "k [REDACTED]",
		});
		expect(redactSecrets("plain text")).toBe("plain text");
	});
});

describe("daily spend ledger and cap ($20/day default)", () => {
	it("adds only the increase of a session total, never double counting", () => {
		const ledger = createSpendLedger({
			storage: null,
			now: () => new Date(2026, 9, 25, 10),
		});
		ledger.observe("a", 1);
		ledger.observe("a", 1);
		ledger.observe("a", 3);
		ledger.observe("b", 2);
		expect(ledger.snapshot().todayUsd).toBeCloseTo(5);
		expect(ledger.snapshot().lifetimeUsd).toBeCloseTo(5);
	});

	it("resets today at local midnight but keeps the lifetime total", () => {
		let now = new Date(2026, 9, 25, 23, 59);
		const ledger = createSpendLedger({ storage: null, now: () => now });
		ledger.observe("a", 4);
		now = new Date(2026, 9, 26, 0, 1);
		expect(ledger.snapshot()).toMatchObject({
			day: localDay(now),
			todayUsd: 0,
			lifetimeUsd: 4,
		});
		ledger.observe("a", 5);
		expect(ledger.snapshot()).toMatchObject({ todayUsd: 1, lifetimeUsd: 5 });
	});

	it("survives a restart through storage", () => {
		const storage = memoryStorage();
		const now = () => new Date(2026, 9, 25, 12);
		createSpendLedger({ storage, now }).observe("a", 7.5);
		const reborn = createSpendLedger({ storage, now });
		expect(reborn.snapshot().todayUsd).toBeCloseTo(7.5);
		// The same session total reported again after restart adds nothing.
		reborn.observe("a", 7.5);
		expect(reborn.snapshot().todayUsd).toBeCloseTo(7.5);
	});

	it("bug 17: a session total that dips (reopen, rehydrate) is never counted twice", () => {
		const ledger = createSpendLedger({
			storage: null,
			now: () => new Date(2026, 9, 25, 10),
		});
		ledger.observe("a", 0.1);
		// Reopening resets the visible total to 0, then hydration restores it.
		ledger.observe("a", 0);
		ledger.observe("a", 0.1);
		expect(ledger.snapshot().todayUsd).toBeCloseTo(0.1, 10);
		expect(ledger.snapshot().lifetimeUsd).toBeCloseTo(0.1, 10);
		// A partial total mid-hydration, then the full one: still no re-count.
		ledger.observe("a", 0.04);
		ledger.observe("a", 0.15);
		expect(ledger.snapshot().lifetimeUsd).toBeCloseTo(0.15, 10);
	});

	it("bug 17: two live ledgers (two windows) never re-add from a stale copy", () => {
		const storage = memoryStorage();
		const now = () => new Date(2026, 9, 25, 12);
		const one = createSpendLedger({ storage, now });
		const two = createSpendLedger({ storage, now });
		one.observe("a", 1);
		two.observe("a", 1);
		two.observe("b", 0.5);
		one.observe("a", 1.25);
		expect(createSpendLedger({ storage, now }).snapshot()).toMatchObject({
			todayUsd: 1.75,
			lifetimeUsd: 1.75,
		});
	});

	it("keeps the catalog-priced part apart so the meter can say estimated vs from OpenRouter", () => {
		const ledger = createSpendLedger({
			storage: null,
			now: () => new Date(2026, 9, 25, 10),
		});
		ledger.observe("a", 1, 0);
		expect(ledger.snapshot()).toMatchObject({
			todayUsd: 1,
			todayEstimatedUsd: 0,
			lifetimeEstimatedUsd: 0,
		});
		ledger.observe("b", 0.5, 0.5);
		expect(ledger.snapshot()).toMatchObject({
			todayUsd: 1.5,
			todayEstimatedUsd: 0.5,
		});
	});

	it("bug 16: the previous day does not stick in storage after midnight", () => {
		const storage = memoryStorage();
		let now = new Date(2026, 9, 25, 23, 59);
		createSpendLedger({ storage, now: () => now }).observe("a", 0.35);
		now = new Date(2026, 9, 26, 0, 5);
		// Reading (no new cost) is enough to roll the stored day.
		createSpendLedger({ storage, now: () => now }).snapshot();
		const stored = JSON.parse(storage.getItem("rogue.spend-ledger.v1") ?? "{}");
		expect(stored.day).toBe(localDay(now));
		expect(stored.todayUsd).toBe(0);
		expect(stored.lifetimeUsd).toBeCloseTo(0.35, 10);
	});

	it("tolerates a corrupted store", () => {
		const storage = memoryStorage();
		storage.setItem("rogue.spend-ledger.v1", "{not json");
		expect(createSpendLedger({ storage }).snapshot().todayUsd).toBe(0);
	});

	it("stops the run when today's spend reaches the cap, and logs once", async () => {
		const { controller, store, log } = rig();
		expect(controller.checkSpend("s1", 19.99, KIMI).exceeded).toBe(false);
		expect(controller.checkSpend("s1", 20, KIMI).exceeded).toBe(true);
		expect(controller.checkSpend("s1", 20.5, KIMI).exceeded).toBe(true);
		await log.flush();
		const logged = (store.dump().s1 ?? []).filter(
			(e) => e.type === "spend-limit-reached",
		);
		expect(logged).toHaveLength(1);
		expect(logged[0]?.usage).toEqual({ costUsd: 20, costKind: "estimated" });
		expect(logged[0]?.notice).toMatch(/daily limit/);
	});

	it("honors an edited limit and a removed cap", () => {
		const { controller, setSettings } = rig();
		setSettings({ dailySpendLimitUsd: 5 });
		expect(controller.checkSpend("s1", 5, KIMI).exceeded).toBe(true);
		setSettings({ dailySpendLimitUsd: null });
		expect(controller.checkSpend("s2", 9999, KIMI).exceeded).toBe(false);
	});

	it("blocks automatic takeover once the cap is reached", () => {
		const { controller } = rig({ autoTakeover: true });
		controller.beginRequest("s1", "go");
		controller.checkSpend("s1", 20, KIMI);
		const d = controller.handleStall({
			sessionId: "s1",
			current: KIMI,
			detail: "stuck",
		});
		expect(d.mode).toBe("offer");
	});
});

describe("routing log", () => {
	it("keeps events in order and merges stored history without duplicates", async () => {
		const store = createMemoryRoutingStore();
		const log = createRoutingLog({ store });
		const a = log.append({
			type: "session-routed",
			sessionId: "s1",
			requestId: "r",
			previous: null,
			next: KIMI,
			reason: "app_default",
			initiator: "system",
		});
		await log.flush();
		const merged = await log.hydrate("s1");
		expect(merged.map((e) => e.id)).toEqual([a.id]);
	});
});

describe("manual model switches are logged", () => {
	it("recordUserSwitch stores previous/next/reason/initiator and survives a restart", async () => {
		const { controller, log, store } = rig();
		controller.beginRequest("s1", "Fix the bug");
		controller.recordRouted("s1", KIMI);
		controller.recordUserSwitch("s1", KIMI, QWEN);
		await log.flush();
		const reloaded = createRoutingLog({ store });
		const events = await reloaded.hydrate("s1");
		expect(events.map((e) => e.type)).toEqual([
			"session-routed",
			"model-switched",
		]);
		expect(events[0]).toMatchObject({
			reason: "app_default",
			initiator: "system",
		});
		expect(events[1]).toMatchObject({
			reason: "user_selected",
			initiator: "user",
			previous: { modelId: KIMI.modelId },
			next: { modelId: QWEN.modelId },
		});
		expect(events[1]?.requestId).toBeTruthy();
	});

	it("a user-selected initial model is attributed to the user", () => {
		const { controller } = rig();
		const event = controller.recordRouted("s2", QWEN, "user_selected");
		expect(event.initiator).toBe("user");
	});
});
