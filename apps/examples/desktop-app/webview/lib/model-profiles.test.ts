// Deterministic, key-free tests. The storage here is an in-memory fake
// (MOCK), not a real browser localStorage; nothing contacts OpenRouter.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getInitialChatConfig } from "@/hooks/chat-session/constants";
import { buildModelPickerData } from "@/lib/featured-models";
import {
	CAPABILITY_KEYS,
	defaultSessionRouting,
	getDefaultProfile,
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
			MODEL_PROFILES.map((p) => [p.profileId, p.openRouterModelId]),
		).toEqual([
			["kimi-main", "moonshotai/kimi-k2.5"],
			["qwen-coder", "qwen/qwen3-coder"],
			["deepseek-reasoning", "deepseek/deepseek-v3.2"],
		]);
	});

	it("starts every capability unverified with no date", () => {
		for (const profile of MODEL_PROFILES) {
			expect(profile.verification).toBe("unverified");
			for (const key of CAPABILITY_KEYS) {
				expect(profile.verifiedCapabilities[key]).toEqual({
					status: "unverified",
					verifiedAt: null,
				});
			}
		}
	});

	it("matches model ids exactly: variants are not profiles", () => {
		expect(profileForOpenRouterModelId("qwen/qwen3-coder")?.profileId).toBe(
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

describe("new-session default (Kimi) and explicit selection", () => {
	it("defaults a fresh install to OpenRouter + Kimi", () => {
		expect(
			resolveNewSessionModel({
				routing: null,
				lastProvider: "",
				lastModelByProvider: {},
			}),
		).toMatchObject({
			provider: "openrouter",
			model: "moonshotai/kimi-k2.5",
			profileId: "kimi-main",
			source: "app-default",
		});
	});

	it("does not let a setup-written OpenRouter model override the default", () => {
		const resolved = resolveNewSessionModel({
			routing: defaultSessionRouting(),
			lastProvider: "openrouter",
			lastModelByProvider: { openrouter: "some/other-model" },
		});
		expect(resolved.model).toBe("moonshotai/kimi-k2.5");
	});

	it("keeps an explicit user selection and never forces it back to Kimi", () => {
		const storage = fakeStorage();
		recordUserSelection("openrouter", "qwen/qwen3-coder", storage);
		const resolved = resolveNewSessionModel({
			routing: readSessionRouting(storage),
			lastProvider: "openrouter",
			lastModelByProvider: { openrouter: "qwen/qwen3-coder" },
		});
		expect(resolved).toMatchObject({
			model: "qwen/qwen3-coder",
			profileId: "qwen-coder",
			source: "user-selection",
		});
	});

	it("keeps an explicit non-profile OpenRouter model with a null profile id", () => {
		const storage = fakeStorage();
		recordUserSelection("openrouter", "mistralai/devstral-2", storage);
		const resolved = resolveNewSessionModel({
			routing: readSessionRouting(storage),
			lastProvider: "openrouter",
			lastModelByProvider: {},
		});
		expect(resolved.model).toBe("mistralai/devstral-2");
		expect(resolved.profileId).toBeNull();
	});

	it("survives a restart: persisted JSON re-read yields the same routing", () => {
		const first = fakeStorage();
		recordUserSelection(
			"openrouter",
			"deepseek/deepseek-v3.2",
			first,
			new Date("2026-10-25T00:00:00Z"),
		);
		// "Restart": new storage object seeded only from the serialized bytes.
		const second = fakeStorage({
			[SESSION_ROUTING_STORAGE_KEY]:
				first.getItem(SESSION_ROUTING_STORAGE_KEY) ?? "",
		});
		expect(readSessionRouting(second)).toEqual(readSessionRouting(first));
		expect(readSessionRouting(second)?.profileId).toBe("deepseek-reasoning");
	});

	it("persists the profile id, not the label", () => {
		const storage = fakeStorage();
		recordUserSelection("openrouter", "moonshotai/kimi-k2.5", storage);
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
			recordUserSelection("openrouter", "qwen/qwen3-coder", fakeStorage())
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
		expect(config.model).toBe("moonshotai/kimi-k2.5");
	});

	it("honors an explicit selection written by the picker", () => {
		const storage = stubWindow();
		recordUserSelection("openrouter", "qwen/qwen3-coder", storage);
		storage.setItem(
			MODEL_SELECTION_STORAGE_KEY,
			JSON.stringify({
				lastProvider: "openrouter",
				lastModelByProvider: { openrouter: "qwen/qwen3-coder" },
			}),
		);
		expect(getInitialChatConfig("local").model).toBe("qwen/qwen3-coder");
	});

	it("keeps another provider the user set up deliberately", () => {
		stubWindow({
			[MODEL_SELECTION_STORAGE_KEY]: JSON.stringify({
				lastProvider: "ollama",
				lastModelByProvider: { ollama: "llama3" },
			}),
		});
		const config = getInitialChatConfig("local");
		expect(config.provider).toBe("ollama");
		expect(config.model).toBe("llama3");
	});
});

describe("picker data", () => {
	it("puts the three labeled profiles first with role text; others stay reachable", () => {
		const { options, sections } = buildModelPickerData("openrouter", [
			{ id: "qwen/qwen3-coder", name: "Qwen3 Coder" },
			{ id: "mistralai/devstral-2", name: "Devstral 2" },
		]);
		expect(options.slice(0, 3).map((o) => o.value)).toEqual([
			"moonshotai/kimi-k2.5",
			"qwen/qwen3-coder",
			"deepseek/deepseek-v3.2",
		]);
		expect(options[0]?.label).toBe("Kimi - Main Agent");
		expect(options.slice(0, 3).every((o) => !!o.description)).toBe(true);
		expect(options.filter((o) => o.value === "qwen/qwen3-coder")).toHaveLength(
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
			shouldShowReasoningControl("openrouter", "deepseek/deepseek-v3.2", true),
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
