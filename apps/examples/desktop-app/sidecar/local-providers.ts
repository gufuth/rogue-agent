import { execFile } from "node:child_process";

export interface LocalProviderModelInfo {
	id: string;
	contextLength?: number;
	loaded?: boolean;
	quantization?: string;
}

export interface LocalProviderHealthResult {
	providerId: string;
	baseUrl: string;
	online: boolean;
	latencyMs?: number;
	models: LocalProviderModelInfo[];
	error?: string;
}

export interface UnloadLocalProviderResult {
	ok: boolean;
	skipped?: boolean;
	reason?: string;
}

const DEFAULT_BASE_URLS: Record<string, string> = {
	lmstudio: "http://localhost:1234/v1",
	strata: "http://127.0.0.1:8080/v1",
};

function trimTrailingSlashes(value: string): string {
	return value.replace(/\/+$/, "");
}

export function isLoopbackUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return false;
		}
		const host = parsed.hostname.toLowerCase();
		return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
	} catch {
		return false;
	}
}

async function probeLmStudioNativeModels(
	baseUrl: string,
	startedAt: number,
): Promise<LocalProviderHealthResult | undefined> {
	try {
		const origin = new URL(baseUrl).origin;
		const res = await fetch(`${origin}/api/v0/models`, {
			method: "GET",
			signal: AbortSignal.timeout(1_500),
		});
		if (!res.ok) return undefined;
		const payload = (await res.json()) as {
			data?: Array<{
				id?: string;
				state?: string;
				quantization?: string;
				loaded_context_length?: number;
				max_context_length?: number;
			}>;
		};
		if (!Array.isArray(payload?.data)) return undefined;
		const models: LocalProviderModelInfo[] = payload.data
			.filter((item) => typeof item?.id === "string" && item.id.trim().length > 0)
			.map((item) => ({
				id: String(item.id),
				loaded: item.state === "loaded" ? true : item.state === "not-loaded" ? false : undefined,
				quantization:
					typeof item.quantization === "string" && item.quantization.trim()
						? item.quantization.trim()
						: undefined,
				contextLength:
					typeof item.loaded_context_length === "number"
						? item.loaded_context_length
						: typeof item.max_context_length === "number"
							? Math.min(item.max_context_length, 32_768)
							: undefined,
			}));
		return {
			providerId: "lmstudio",
			baseUrl,
			online: true,
			latencyMs: Date.now() - startedAt,
			models,
		};
	} catch {
		return undefined;
	}
}

export async function checkLocalProviderHealth(input: {
	providerId: string;
	baseUrl?: string;
}): Promise<LocalProviderHealthResult> {
	const providerId = input.providerId.trim().toLowerCase();
	const baseUrl = trimTrailingSlashes(
		input.baseUrl?.trim() || DEFAULT_BASE_URLS[providerId] || "",
	);
	if (!baseUrl || !isLoopbackUrl(baseUrl)) {
		return {
			providerId,
			baseUrl,
			online: false,
			models: [],
			error: "Local provider health check requires a loopback URL.",
		};
	}

	const startedAt = Date.now();
	if (providerId === "lmstudio") {
		const nativeResult = await probeLmStudioNativeModels(baseUrl, startedAt);
		if (nativeResult) {
			return nativeResult;
		}
	}

	try {
		const res = await fetch(`${baseUrl}/models`, {
			method: "GET",
			signal: AbortSignal.timeout(1_500),
		});
		const latencyMs = Date.now() - startedAt;
		if (!res.ok) {
			return {
				providerId,
				baseUrl,
				online: false,
				latencyMs,
				models: [],
				error: `HTTP ${res.status} from ${baseUrl}/models`,
			};
		}
		const payload = (await res.json()) as {
			data?: Array<{
				id?: string;
				max_context_length?: number;
				loaded_context_length?: number;
				context_length?: number;
			}>;
		};
		const models: LocalProviderModelInfo[] = Array.isArray(payload?.data)
			? payload.data
					.filter((item) => typeof item?.id === "string" && item.id.trim().length > 0)
					.map((item) => ({
						id: String(item.id),
						contextLength:
							typeof item.loaded_context_length === "number"
								? item.loaded_context_length
								: typeof item.max_context_length === "number"
									? providerId === "lmstudio"
										? Math.min(item.max_context_length, 32_768)
										: item.max_context_length
									: typeof item.context_length === "number"
										? providerId === "lmstudio"
											? Math.min(item.context_length, 32_768)
											: item.context_length
										: undefined,
					}))
			: [];
		return {
			providerId,
			baseUrl,
			online: true,
			latencyMs,
			models,
		};
	} catch (error) {
		return {
			providerId,
			baseUrl,
			online: false,
			latencyMs: Date.now() - startedAt,
			models: [],
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

export async function unloadLocalProvider(input: {
	providerId: string;
}): Promise<UnloadLocalProviderResult> {
	const providerId = input.providerId.trim().toLowerCase();
	if (providerId !== "lmstudio") {
		return {
			ok: true,
			skipped: true,
			reason: "Only LM Studio supports CLI VRAM unloading.",
		};
	}
	return await new Promise<UnloadLocalProviderResult>((resolve) => {
		execFile(
			"lms",
			["unload", "--all"],
			{ timeout: 5_000, windowsHide: true },
			(error) => {
				if (error) {
					const code = (error as NodeJS.ErrnoException).code;
					if (code === "ENOENT") {
						resolve({
							ok: false,
							skipped: true,
							reason:
								"lms CLI not found on PATH; LM Studio idle TTL (600s) will unload automatically.",
						});
						return;
					}
					resolve({
						ok: false,
						reason: error.message,
					});
					return;
				}
				resolve({ ok: true });
			},
		);
	});
}
