export const LOCAL_PROVIDER_IDS = ["lmstudio", "strata"] as const;
export type LocalProviderId = (typeof LOCAL_PROVIDER_IDS)[number];

export function isLocalProvider(providerId: string | null | undefined): boolean {
	if (!providerId) return false;
	const normalized = providerId.trim().toLowerCase();
	return (
		normalized === "lmstudio" ||
		normalized === "strata" ||
		normalized === "ollama"
	);
}

export type LocalProviderProfile = {
	providerId: LocalProviderId;
	modelId: string;
	displayName: string;
	badge: string;
	contextWindow: number;
	supportsImages: boolean;
	lockedReasoningEffort?: "medium";
	quantNote: string;
	launchCommand?: string;
};

export const LOCAL_PROVIDER_DEFAULTS: Record<
	LocalProviderId,
	{ name: string; baseUrl: string; shortLabel: string }
> = {
	lmstudio: {
		name: "LM Studio (Local)",
		baseUrl: "http://127.0.0.1:1234/v1",
		shortLabel: "LM Studio",
	},
	strata: {
		name: "Strata (Local)",
		baseUrl: "http://127.0.0.1:8080/v1",
		shortLabel: "Strata",
	},
};

export const CURATED_LOCAL_MODELS: readonly LocalProviderProfile[] = [
	{
		providerId: "lmstudio",
		modelId: "ternary-bonsai-2.5-27b",
		displayName: "Ternary Bonsai 2.5 27B",
		badge: "Fast private coding & everyday chat · Fits GPU",
		contextWindow: 32_768,
		supportsImages: true,
		lockedReasoningEffort: "medium",
		quantNote:
			"8.3 GB — fits completely on your 12 GB graphics card with vision and tool use enabled.",
	},
	{
		providerId: "lmstudio",
		modelId: "gemma-4-12b-it-qat",
		displayName: "Gemma 4 12B Unified",
		badge: "Quick offline screenshots & light chat · Fits GPU",
		contextWindow: 32_768,
		supportsImages: true,
		quantNote:
			"7.15 GB — fast offline image reading and light chat on your graphics card.",
	},
	{
		providerId: "strata",
		modelId: "qwen4-35b-a3b-compact",
		displayName: "Qwen4-35B-A3B Compact",
		badge: "Experimental · Slow on 12 GB GPU",
		contextWindow: 32_768,
		supportsImages: false,
		quantNote:
			"Uses ~23 GB across GPU + RAM; overflows 10.7 GB free video memory on a 12 GB card.",
		launchCommand:
			"powershell -ExecutionPolicy Bypass -File G:\\AI\\Scripts\\start_strata.ps1",
	},
];

export function isTernaryBonsaiModel(modelId: string | null | undefined): boolean {
	if (!modelId) return false;
	return /bonsai.*2\.5.*27b|ternary[-_ ]?bonsai/i.test(modelId);
}

export function getCuratedLocalModels(
	providerId: LocalProviderId,
): readonly LocalProviderProfile[] {
	return CURATED_LOCAL_MODELS.filter((item) => item.providerId === providerId);
}
