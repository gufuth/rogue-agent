import { LOCAL_PROVIDER_DEFAULTS } from "./local-providers";

export type ModelGuideEntry = {
	id: string;
	providerId: string;
	modelId: string;
	displayName: string;
	shortName: string;
	tierLabel: string;
	costLabel: "Free" | "Cheap" | "Heavy" | "Backup";
	supportsImages: boolean;
	bestFor: string;
	avoidFor: string;
	notes?: string;
	matchPattern: RegExp;
};

export const MODEL_GUIDE: readonly ModelGuideEntry[] = [
	{
		id: "bonsai-2.5",
		providerId: "lmstudio",
		modelId: "ternary-bonsai-2.5-27b",
		displayName: "Ternary Bonsai 2.5 27B",
		shortName: "Bonsai 2.5",
		tierLabel: "Local Fast · Free",
		costLabel: "Free",
		supportsImages: false,
		bestFor:
			"Everyday local coding, single-file edits, and quick agent tasks.",
		avoidFor:
			"Screenshots or images (text-only), and large 5+ file refactors.",
		notes: "Runs on your RTX 4070 SUPER; reasoning effort locked to medium.",
		matchPattern: /bonsai.*2\.5.*27b|ternary[-_ ]?bonsai/i,
	},
	{
		id: "gemma-4-12b",
		providerId: "lmstudio",
		modelId: "gemma-4-12b-it-qat",
		displayName: "Gemma 4 12B Unified",
		shortName: "Gemma 4 12B",
		tierLabel: "Local Fast · Free",
		costLabel: "Free",
		supportsImages: true,
		bestFor:
			"Screenshots, UI review, reading images, and fast general chat offline.",
		avoidFor:
			"Deep multi-step coding or large multi-file refactors.",
		notes: "Runs on your RTX 4070 SUPER with native image input.",
		matchPattern: /gemma[-_ ]?4[-_ ]?12b/i,
	},
	{
		id: "qwen4-strata",
		providerId: "strata",
		modelId: "qwen4-35b-a3b-balanced",
		displayName: "Qwen4-35B-A3B Balanced",
		shortName: "Qwen4 Balanced",
		tierLabel: "Local Heavy · Free",
		costLabel: "Free",
		supportsImages: true,
		bestFor:
			"Offline architecture, multimodal UI/vision review, and hard debugging with MTP drafting.",
		avoidFor:
			"Light quick edits when LM Studio fast local models are already warm.",
		notes: "Balanced (22.64 GB) + PLE-Q8_0 (21.76 GB in host RAM) + MTP + Vision on :8080.",
		matchPattern: /qwen\s*4[-_ ]?35b|qwen4-35b-a3b-balanced/i,
	},
	{
		id: "deepseek-flash",
		providerId: "openrouter",
		modelId: "deepseek/deepseek-v4.1-flash",
		displayName: "DeepSeek V4.1 Flash",
		shortName: "DeepSeek Flash",
		tierLabel: "Cloud · Cheap",
		costLabel: "Cheap",
		supportsImages: true,
		bestFor:
			"Everyday cloud all-rounder: coding, debugging, screenshots, and long context.",
		avoidFor:
			"Jobs juggling a very long list of MCP tools at once.",
		matchPattern: /deepseek[-_/ ]v4\.1[-_ ]?flash/i,
	},
	{
		id: "gpt-6-luna",
		providerId: "openrouter",
		modelId: "openai/gpt-6-luna",
		displayName: "GPT-6 Luna",
		shortName: "GPT-6 Luna",
		tierLabel: "Cloud · Coding",
		costLabel: "Cheap",
		supportsImages: true,
		bestFor:
			"Focused multi-file coding and well-specified refactors (open-weight parity: qwen/qwen4-35b-a3b).",
		avoidFor:
			"Trivial single-line edits where DeepSeek Flash is cheaper.",
		matchPattern: /gpt[-_ ]?6[-_ ]?luna|qwen4[-_ ]?35b/i,
	},
	{
		id: "claude-sonnet-5.5",
		providerId: "openrouter",
		modelId: "anthropic/claude-sonnet-5.5",
		displayName: "Claude Sonnet 5.5",
		shortName: "Sonnet 5.5",
		tierLabel: "Cloud · Heavy",
		costLabel: "Heavy",
		supportsImages: true,
		bestFor:
			"Main agent orchestration, complex tool chains, and architectural specs (escalation: openai/gpt-6.1-sol or moonshotai/kimi-k3).",
		avoidFor:
			"Simple questions where DeepSeek Flash is sufficient.",
		matchPattern: /claude[-_ ]?sonnet[-_ ]?5\.5|gpt[-_ ]?6\.1[-_ ]?sol|kimi[-_ ]?k3/i,
	},
	{
		id: "mimo-flash",
		providerId: "openrouter",
		modelId: "xiaomi/mimo-v2.6-flash",
		displayName: "MiMo V2.6 Flash",
		shortName: "MiMo Flash",
		tierLabel: "Cloud · Backup",
		costLabel: "Backup",
		supportsImages: false,
		bestFor:
			"Ultra-cheap quick backup when another cloud model is down.",
		avoidFor:
			"Multi-step tool runs or complex architecture.",
		matchPattern: /mimo[-_ ]v2\.6[-_ ]flash/i,
	},
];

export function lookupModelGuide(
	providerId: string | null | undefined,
	modelId: string | null | undefined,
): ModelGuideEntry | undefined {
	const p = (providerId ?? "").trim().toLowerCase();
	const m = (modelId ?? "").trim();
	if (!m) return undefined;
	const exact = MODEL_GUIDE.find(
		(entry) =>
			(!p || entry.providerId === p) &&
			entry.modelId.toLowerCase() === m.toLowerCase(),
	);
	if (exact) return exact;
	return MODEL_GUIDE.find(
		(entry) => (!p || entry.providerId === p) && entry.matchPattern.test(m),
	);
}

/**
 * Resolves a curated local preset (like `ternary-bonsai-2.5-27b`) to the exact
 * live ID reported by LM Studio or Strata (like `prism-ml/ternary-bonsai-2.5-27b-q2_0`).
 */
export function matchLiveLocalModelId(
	presetModelId: string,
	discovered: readonly { id: string }[],
): string | undefined {
	const exact = discovered.find((d) => d.id === presetModelId);
	if (exact) return exact.id;
	const guide = MODEL_GUIDE.find(
		(entry) =>
			entry.modelId.toLowerCase() === presetModelId.toLowerCase() ||
			entry.matchPattern.test(presetModelId),
	);
	if (!guide) return undefined;
	return discovered.find((d) => guide.matchPattern.test(d.id))?.id;
}

export type AdvisorOption = {
	providerId: string;
	modelId: string;
	displayName: string;
	tierLabel: string;
	reason: string;
	baseUrl?: string;
};

export type TaskAdvice = {
	kind:
		| "image-mismatch"
		| "too-large-for-local"
		| "tool-heavy"
		| "coding-on-gemma"
		| "overkill-cost"
		| "explicit";
	headline: string;
	options: AdvisorOption[];
};

function toAdvisorOption(
	guideId: string,
	reason: string,
): AdvisorOption | undefined {
	const entry = MODEL_GUIDE.find((g) => g.id === guideId);
	if (!entry) return undefined;
	const baseUrl =
		entry.providerId === "lmstudio"
			? LOCAL_PROVIDER_DEFAULTS.lmstudio.baseUrl
			: entry.providerId === "strata"
				? LOCAL_PROVIDER_DEFAULTS.strata.baseUrl
				: undefined;
	return {
		providerId: entry.providerId,
		modelId: entry.modelId,
		displayName: entry.shortName,
		tierLabel: entry.tierLabel,
		reason,
		...(baseUrl ? { baseUrl } : {}),
	};
}

function buildOptions(
	specs: Array<[guideId: string, reason: string]>,
): AdvisorOption[] {
	return specs
		.map(([id, reason]) => toAdvisorOption(id, reason))
		.filter((opt): opt is AdvisorOption => Boolean(opt));
}

const MULTI_FILE_OR_ARCH_PATTERN =
	/\b(refactor|architect(?:ure)?|audit|codebase|migrate|migration|across\s+(?:the\s+)?(?:repo|files|modules|project)|multiple\s+files|multi[- ]file|entire\s+app)\b/i;
const TOOL_HEAVY_PATTERN =
	/\b(mcp|browser|playwright|deploy|kubernetes|terraform|pipeline|workflow|orchestrat|database\s+migration|github\s+actions|ci\/cd)\b/i;
const CODING_PATTERN =
	/\b(bug|fix|typescript|javascript|python|rust|function|component|class|compile|test|stack\s*trace|error|syntax|api|endpoint|sql)\b/i;

export function adviseModelForTask(input: {
	prompt: string;
	imageCount: number;
	fileCount: number;
	currentProviderId: string;
	currentModelId: string;
	explicit?: boolean;
}): TaskAdvice | null {
	const prompt = input.prompt.trim();
	const provider = input.currentProviderId.trim().toLowerCase();
	const currentGuide = lookupModelGuide(provider, input.currentModelId);
	const isLocalFast = provider === "lmstudio";
	const isHeavyScope =
		prompt.length >= 2500 ||
		input.fileCount >= 3 ||
		MULTI_FILE_OR_ARCH_PATTERN.test(prompt);
	const isToolHeavy = TOOL_HEAVY_PATTERN.test(prompt);
	const isCoding = CODING_PATTERN.test(prompt);

	// 1. Image mismatch (highest priority: model physically cannot see attachments)
	if (input.imageCount > 0 && currentGuide && !currentGuide.supportsImages) {
		return {
			kind: "image-mismatch",
			headline: `${currentGuide.shortName} is text-only and can't read your ${input.imageCount === 1 ? "image" : "images"}. Switch to:`,
			options: buildOptions([
				["gemma-4-12b", "Reads screenshots offline for free on your GPU."],
				["deepseek-flash", "Strong vision + coding together in the cloud."],
			]),
		};
	}

	// 2. Large / multi-file job on Local Fast (32K window & 27B quant limits)
	if (isLocalFast && isHeavyScope) {
		return {
			kind: "too-large-for-local",
			headline:
				"Big multi-file job — may crowd Local Fast's 32K window. Stronger fits:",
			options: buildOptions([
				["qwen4-strata", "Local Qwen4-35B-A3B Balanced + PLE-Q8_0 + MTP + Vision on :8080."],
				["gpt-6-luna", "Built for multi-file refactors (open-weight parity: qwen/qwen4-35b-a3b)."],
				["deepseek-flash", "Fast everyday cloud fallback with long context."],
			]),
		};
	}

	// 3. Heavy multi-tool / MCP orchestration on Local Fast or Qwen Coder
	if (
		isToolHeavy &&
		(isLocalFast || currentGuide?.id === "gpt-6-luna")
	) {
		return {
			kind: "tool-heavy",
			headline:
				"Tool-heavy job — these stay steadier across long tool chains:",
			options: buildOptions([
				["claude-sonnet-5.5", "Steadiest on complex multi-tool & MCP jobs."],
				["deepseek-flash", "Cheap cloud all-rounder when tool count is moderate."],
			]),
		};
	}

	// 4. Coding / debugging drafted on Gemma 4 12B with no images
	if (
		currentGuide?.id === "gemma-4-12b" &&
		input.imageCount === 0 &&
		prompt.length >= 60 &&
		isCoding
	) {
		return {
			kind: "coding-on-gemma",
			headline:
				"For text-only coding, Bonsai 2.5 or GPT-6 Luna is sharper than Gemma 4:",
			options: buildOptions([
				["bonsai-2.5", "Your primary local coding brain (free on GPU)."],
				["gpt-6-luna", "Stronger for multi-file code edits (open-weight parity: qwen/qwen4-35b-a3b)."],
			]),
		};
	}

	// 5. Simple short question on expensive Claude Sonnet 5.5
	if (
		currentGuide?.id === "claude-sonnet-5.5" &&
		input.imageCount === 0 &&
		input.fileCount === 0 &&
		prompt.length >= 12 &&
		prompt.length <= 160 &&
		!isHeavyScope &&
		!isToolHeavy
	) {
		return {
			kind: "overkill-cost",
			headline:
				"Quick task — Kimi is ~15x pricier than DeepSeek. Save balance with:",
			options: buildOptions([
				["bonsai-2.5", "Free & fast on your RTX 4070 SUPER."],
				["deepseek-flash", "Fast cloud everyday model at a fraction of the cost."],
			]),
		};
	}

	if (!input.explicit) {
		return null;
	}

	// Explicit "Suggest model" click when no mismatch fired
	if (input.imageCount > 0) {
		return {
			kind: "explicit",
			headline: "Recommended for image & screenshot tasks:",
			options: buildOptions([
				["gemma-4-12b", "Best local: reads screenshots offline for free."],
				["deepseek-flash", "Best cloud: strong vision + coding."],
			]),
		};
	}

	if (isHeavyScope) {
		return {
			kind: "explicit",
			headline: "Recommended for multi-file or architecture work:",
			options: buildOptions([
				["qwen4-strata", "Local Qwen4-35B-A3B Balanced + PLE-Q8_0 + MTP + Vision on :8080."],
				["gpt-6-luna", "Best cloud coder for large refactors."],
				["claude-sonnet-5.5", "Best cloud if coordinating lots of tools."],
			]),
		};
	}

	if (isToolHeavy) {
		return {
			kind: "explicit",
			headline: "Recommended for tool-heavy or MCP workflows:",
			options: buildOptions([
				["claude-sonnet-5.5", "Best cloud: steadiest across many tools."],
				["deepseek-flash", "Cheaper cloud option for moderate tool use."],
				["qwen4-strata", "Local Qwen4-35B-A3B Balanced on :8080."],
			]),
		};
	}

	return {
		kind: "explicit",
		headline: "Best everyday picks for this task:",
		options: buildOptions([
			["bonsai-2.5", "Best local: fast everyday coding & chat (free on GPU)."],
			["deepseek-flash", "Best cloud: cheap all-rounder with long context."],
			["qwen4-strata", "Local Qwen4-35B-A3B Balanced on :8080."],
		]),
	};
}

export function getEscalationOptions(
	currentProviderId: string,
	currentModelId: string,
	reason: "stall" | "failure" | "context",
): AdvisorOption[] {
	const provider = currentProviderId.trim().toLowerCase();
	const currentGuide = lookupModelGuide(provider, currentModelId);

	if (provider === "lmstudio") {
		if (reason === "context") {
			return buildOptions([
				["deepseek-flash", "Cloud long context + fast continuation."],
				["gpt-6-luna", "Cloud coding specialist with large context."],
				["qwen4-strata", "Local Qwen4-35B-A3B Balanced on :8080."],
			]);
		}
		return buildOptions([
			["qwen4-strata", "Local Qwen4-35B-A3B Balanced step-up on :8080."],
			["deepseek-flash", "Fast cloud fallback to finish the job."],
			["gpt-6-luna", "Cloud coding specialist for stubborn edits."],
		]);
	}

	if (provider === "strata") {
		return buildOptions([
			["deepseek-flash", "Fast cloud all-rounder to pick up from here."],
			["gpt-6-luna", "Cloud coding specialist for multi-file fixes."],
			["claude-sonnet-5.5", "Heaviest cloud model for complex tool chains."],
		]);
	}

	// OpenRouter cloud escalation
	if (currentGuide?.id === "gpt-6-luna") {
		return buildOptions([
			["claude-sonnet-5.5", "Steadier on complex multi-tool steps."],
			["deepseek-flash", "Strong all-round debugger and fallback."],
		]);
	}
	if (currentGuide?.id === "claude-sonnet-5.5") {
		return buildOptions([
			["deepseek-flash", "Fast everyday cloud fallback."],
			["gpt-6-luna", "Focused coding specialist."],
		]);
	}
	return buildOptions([
		["gpt-6-luna", "Focused coding specialist."],
		["claude-sonnet-5.5", "Heaviest cloud model for tool-heavy tasks."],
	]);
}
