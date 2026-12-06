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
		baseUrl: "http://localhost:1234/v1",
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
		badge: "Q2_0 / PQ2_0 · Effort: Medium · 32K",
		contextWindow: 32_768,
		supportsImages: false,
		lockedReasoningEffort: "medium",
		quantNote:
			"Stock LM Studio: Q2_0 or PQ2_0 (PTQ1_0 only on Prism fork). Set -np 1 --min-p 0 -ctk q8_0 -ctv q8_0 -fa on for 32K context (medium effort). Optional mmproj-Q8_0 adds 0.47B vision. Idle TTL: 600s.",
	},
	{
		providerId: "lmstudio",
		modelId: "gemma-4-12b-it-qat",
		displayName: "Gemma 4 12B Unified",
		badge: "QAT Q4_0 · Vision · 32K",
		contextWindow: 32_768,
		supportsImages: true,
		quantNote:
			"Post-June 5, 2026 QAT Q4_0 GGUF. Set -ctk q8_0 -ctv q8_0 -fa on for 32K context. Idle TTL: 600s.",
	},
	{
		providerId: "strata",
		modelId: "qwen4-35b-a3b-balanced",
		displayName: "Qwen4-35B-A3B Balanced",
		badge: "Balanced + PLE-Q8_0 + MTP + Vision · 32K",
		contextWindow: 32_768,
		supportsImages: true,
		quantNote:
			"Balanced (22.64 GB) + PLE-Q8_0 (21.76 GB host RAM) + MTP + Vision on 127.0.0.1:8080. Always use -t 8 (P-cores), never 28.",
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
