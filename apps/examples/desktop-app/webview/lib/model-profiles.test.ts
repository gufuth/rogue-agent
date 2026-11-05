// Deterministic, key-free tests. The storage here is an in-memory fake
// (MOCK), not a real browser localStorage; nothing contacts OpenRouter.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getInitialChatConfig } from "@/hooks/chat-session/constants";
import { buildModelPickerData } from "@/lib/featured-models";
import {
	CAPABILITY_KEYS,
	defaultSessionRouting,
	getDefaultProfile,
	CORE_PROFILES,
	MODEL_PROFILES,
	parseSessionRouting,
	profileForOpenRouterModelId,
	readSessionRouting,
	recordUserSelection,
	resolveNewSessionModel,
	SESSION_ROUTING_STORAGE_KEY,
	shouldShowReasoningControl,
} from "@/lib/model-profiles";
import { MODEL_SELECTION_STORAGE_KEY } from "@/lib/model-selection";

function fakeStorage(seed: Record<string, string> = {}) {
	const data = new Map(Object.entries(seed));
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => void data.set(key, value),
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("profile registry", () => {
	it("holds the three profiles with exact OpenRouter ids and stable ids", () => {
		expect(
			CORE_PROFILES.map((p) => [p.profileId, p.openRouterModelId]),
		).toEqual([
			["kimi-main", "deepseek/deepseek-v4.1-flash"],
			["qwen-coder", "qwen/qwen3-coder-next"],
			["deepseek-reasoning", "deepseek/deepseek-v4.1-flash"],
		]);
	});

	it("marks only live-evidenced capabilities, with the check date", () => {
		const status = (id: string, key: (typeof CAPABILITY_KEYS)[number]) =>
			MODEL_PROFILES.find((p) => p.profileId === id)?.verifiedCapabilities[key];
		for (const profile of CORE_PROFILES) {
			// Whole-profile verification stays off: streaming, failover and
			// refusal behavior are not live-proven.
			expect(profile.verification).toBe("unverified");
			expect(profile.verifiedCapabilities.streaming).toEqual({
				status: "unverified",
				verifiedAt: null,
			});
			expect(profile.verifiedCapabilities.toolCalling).toEqual({
				status: "verified",
				verifiedAt: "2026-10-25",
			});
			expect(profile.verifiedCapabilities.longContext.status).toBe("verified");
		}
		expect(status("kimi-main", "imageInput")?.status).toBe("verified");
		expect(status("qwen-coder", "imageInput")?.status).toBe("unsupported");
		expect(status("qwen-coder", "reasoning")?.status).toBe("unsupported");
		expect(status("deepseek-reasoning", "reasoning")?.status).toBe("verified");
		expect(status("deepseek-reasoning", "imageInput")?.status).toBe(
			"unsupported",
		);
	});

	it("matches model ids exactly: variants are not profiles", () => {
		expect(profileForOpenRouterModelId("qwen/qwen3-coder-next")?.profileId).toBe(
			"qwen-coder",
		);
		expect(
			profileForOpenRouterModelId("qwen/qwen3-coder:free"),
		).toBeUndefined();
		expect(
			profileForOpenRouterModelId("qwen/qwen3-coder-plus"),
		).toBeUndefined();
		expect(profileForOpenRouterModelId("moonshotai/kimi-k2")).toBeUndefined();
	});
});

describe("new-session default (application default) and explicit selection", () => {
	it("defaults to OpenRouter + Kimi when nothing is configured", () => {
		expect(resolveNewSessionModel()).toMatchObject({
			provider: "openrouter",
			model: "deepseek/deepseek-v4.1-flash",
			profileId: "kimi-main",
			source: "app-default",
		});
	});

	it("uses the application default the user chose in Routing settings", () => {
		expect(
			resolveNewSessionModel({ appDefaultProfileId: "qwen-coder" }),
		).toMatchObject({
			model: "qwen/qwen3-coder-next",
			profileId: "qwen-coder",
			source: "app-default",
		});
	});

	it("falls back to Kimi for an unknown application default id", () => {
		expect(
			resolveNewSessionModel({ appDefaultProfileId: "not-a-profile" }).model,
		).toBe("deepseek/deepseek-v4.1-flash");
	});

	it("never starts a new session on the last picked model", () => {
		const storage = fakeStorage();
		recordUserSelection("openrouter", "qwen/qwen3-coder-next", storage);
		expect(resolveNewSessionModel().model).toBe("deepseek/deepseek-v4.1-flash");
		// The pick is still recorded for its own session.
		expect(readSessionRouting(storage)?.openRouterModelId).toBe(
			"qwen/qwen3-coder-next",
		);
	});

	it("survives a restart: persisted JSON re-read yields the same routing", () => {
		const first = fakeStorage();
		recordUserSelection(
			"openrouter",
			"xiaomi/mimo-v2.6-flash",
			first,
			new Date("2026-10-25T00:00:00Z"),
		);
		// "Restart": new storage object seeded only from the serialized bytes.
		const second = fakeStorage({
			[SESSION_ROUTING_STORAGE_KEY]:
				first.getItem(SESSION_ROUTING_STORAGE_KEY) ?? "",
		});
		expect(readSessionRouting(second)).toEqual(readSessionRouting(first));
		expect(readSessionRouting(second)?.profileId).toBe("preset-budget");
	});

	it("persists the profile id, not the label", () => {
		const storage = fakeStorage();
		recordUserSelection("openrouter", "deepseek/deepseek-v4.1-flash", storage);
		const raw = storage.getItem(SESSION_ROUTING_STORAGE_KEY) ?? "";
		expect(raw).toContain("kimi-main");
		expect(raw).not.toContain(getDefaultProfile().displayName);
	});

	it("rejects corrupt routing state", () => {
		expect(parseSessionRouting("{not json")).toBeNull();
		expect(
			parseSessionRouting(JSON.stringify({ schemaVersion: 2 })),
		).toBeNull();
		expect(
			parseSessionRouting(
				JSON.stringify({ schemaVersion: 1, openRouterModelId: "   " }),
			),
		).toBeNull();
	});

	it("auto takeover is off by default and in every recorded selection", () => {
		expect(defaultSessionRouting().autoTakeover).toBe(false);
		expect(
			recordUserSelection("openrouter", "qwen/qwen3-coder-next", fakeStorage())
				?.autoTakeover,
		).toBe(false);
	});
});

describe("getInitialChatConfig (window stubbed with in-memory storage)", () => {
	function stubWindow(seed: Record<string, string> = {}) {
		const localStorage = fakeStorage(seed);
		vi.stubGlobal("window", { localStorage });
		return localStorage;
	}

	it("opens new sessions on OpenRouter + Kimi when nothing is saved", () => {
		stubWindow();
		const config = getInitialChatConfig("local");
		expect(config.provider).toBe("openrouter");
		expect(config.model).toBe("deepseek/deepseek-v4.1-flash");
	});

	it("ignores the last picked model: a new session starts on the application default", () => {
		const storage = stubWindow();
		recordUserSelection("openrouter", "qwen/qwen3-coder-next", storage);
		storage.setItem(
			MODEL_SELECTION_STORAGE_KEY,
			JSON.stringify({
				lastProvider: "openrouter",
				lastModelByProvider: { openrouter: "qwen/qwen3-coder-next" },
			}),
		);
		expect(getInitialChatConfig("local").model).toBe("deepseek/deepseek-v4.1-flash");
	});

	it("does not carry another provider's last pick into a new session", () => {
		stubWindow({
			[MODEL_SELECTION_STORAGE_KEY]: JSON.stringify({
				lastProvider: "ollama",
				lastModelByProvider: { ollama: "llama3" },
			}),
		});
		const config = getInitialChatConfig("local");
		expect(config.provider).toBe("openrouter");
		expect(config.model).toBe("deepseek/deepseek-v4.1-flash");
	});
});

describe("picker data", () => {
	it("puts the three labeled profiles first with role text; others stay reachable", () => {
		const { options, sections } = buildModelPickerData("openrouter", [
			{ id: "qwen/qwen3-coder-next", name: "Qwen3 Coder" },
			{ id: "mistralai/devstral-2", name: "Devstral 2" },
		]);
		expect(options.slice(0, 3).map((o) => o.value)).toEqual([
			"deepseek/deepseek-v4.1-flash",
			"qwen/qwen3-coder-next",
			"moonshotai/kimi-k3.1-pro",
		]);
		expect(options[0]?.label).toBe("DeepSeek Flash - Main Agent");
		expect(options.slice(0, 3).every((o) => !!o.description)).toBe(true);
		expect(options.filter((o) => o.value === "qwen/qwen3-coder-next")).toHaveLength(
			1,
		);
		expect(options.some((o) => o.value === "mistralai/devstral-2")).toBe(true);
		expect(sections?.map((s) => s.id)).toEqual(["profiles", "all"]);
	});

	it("other providers are unchanged (flat list)", () => {
		const { options, sections } = buildModelPickerData("ollama", [
			{ id: "a", name: "A" },
		]);
		expect(options).toHaveLength(1);
		expect(sections).toBeUndefined();
	});
});

describe("no fake controls", () => {
	it("hides reasoning for profiles until verified, even if the catalog says yes", () => {
		expect(
			shouldShowReasoningControl("openrouter", "deepseek/deepseek-v4.1-flash", true),
		).toBe(false);
	});
	it("non-profile models follow the catalog flag; unknown stays hidden", () => {
		expect(shouldShowReasoningControl("openrouter", "x/y", true)).toBe(true);
		expect(shouldShowReasoningControl("openrouter", "x/y", false)).toBe(false);
		expect(shouldShowReasoningControl("openrouter", "x/y", null)).toBe(false);
	});
	it("no profile forces a sampling value", () => {
		for (const profile of MODEL_PROFILES) {
			expect(profile).not.toHaveProperty("temperature");
			expect(profile).not.toHaveProperty("topP");
		}
	});
});

describe("model tooltips", () => {
	it("every profile has a plain-words tooltip, and the picker passes it through", () => {
		for (const profile of MODEL_PROFILES) {
			expect(profile.tooltip.length).toBeGreaterThan(30);
		}
		const { options } = buildModelPickerData("openrouter", []);
		const profileModels = new Set(MODEL_PROFILES.map((p) => p.openRouterModelId));
		for (const option of options.filter((o) => profileModels.has(o.value))) {
			expect(option.tooltip).toBeTruthy();
		}
	});
});
