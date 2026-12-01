import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

export interface StartLocalProviderResult {
	ok: boolean;
	online: boolean;
	providerId: string;
	baseUrl: string;
	latencyMs?: number;
	models: LocalProviderModelInfo[];
	error?: string;
}

const STRATA_START_SCRIPT = "G:\\AI\\Scripts\\start_strata.ps1";
const STRATA_STOP_SCRIPT = "G:\\AI\\Scripts\\stop_strata.ps1";

function resolveLmsBinary(): string {
	const candidate = join(
		homedir(),
		".lmstudio",
		"bin",
		process.platform === "win32" ? "lms.exe" : "lms",
	);
	return existsSync(candidate) ? candidate : "lms";
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function runExecFile(
	command: string,
	args: string[],
	timeoutMs: number,
): Promise<{ ok: boolean; error?: Error & { code?: string } }> {
	return new Promise((resolve) => {
		execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (error) => {
			if (error) {
				resolve({ ok: false, error: error as Error & { code?: string } });
				return;
			}
			resolve({ ok: true });
		});
	});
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
	const result = await runExecFile(resolveLmsBinary(), ["unload", "--all"], 15_000);
	if (!result.ok) {
		if (result.error?.code === "ENOENT") {
			return {
				ok: false,
				skipped: true,
				reason:
					"lms CLI not found on PATH; LM Studio idle TTL (600s) will unload automatically.",
			};
		}
		return {
			ok: false,
			reason: result.error?.message ?? "Failed to unload LM Studio.",
		};
	}
	return { ok: true };
}

export async function startLocalProvider(input: {
	providerId: string;
}): Promise<StartLocalProviderResult> {
	const providerId = input.providerId.trim().toLowerCase();
	const current = await checkLocalProviderHealth({ providerId });
	if (current.online) {
		return { ok: true, ...current };
	}

	if (providerId === "lmstudio") {
		await runExecFile(resolveLmsBinary(), ["server", "start", "--port", "1234"], 15_000);
		const deadline = Date.now() + 12_000;
		while (Date.now() < deadline) {
			const health = await checkLocalProviderHealth({ providerId: "lmstudio" });
			if (health.online) {
				return { ok: true, ...health };
			}
			await sleep(600);
		}
		const finalHealth = await checkLocalProviderHealth({ providerId: "lmstudio" });
		return {
			ok: finalHealth.online,
			...finalHealth,
			error: finalHealth.online
				? undefined
				: finalHealth.error || "LM Studio did not respond on localhost:1234.",
		};
	}

	if (providerId === "strata") {
		if (!existsSync(STRATA_START_SCRIPT)) {
			return {
				ok: false,
				online: false,
				providerId: "strata",
				baseUrl: DEFAULT_BASE_URLS.strata,
				models: [],
				error: `Strata launcher script not found at ${STRATA_START_SCRIPT}.`,
			};
		}
		await unloadLocalProvider({ providerId: "lmstudio" }).catch(() => undefined);
		await sleep(500);

		const recentLines: string[] = [];
		const pushOutput = (chunk: Buffer | string) => {
			for (const raw of String(chunk).split(/\r?\n/)) {
				const line = raw.trim();
				if (line) {
					recentLines.push(line);
					if (recentLines.length > 10) recentLines.shift();
				}
			}
		};

		let exited = false;
		let exitCode: number | null = null;
		const child = spawn(
			"powershell.exe",
			["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", STRATA_START_SCRIPT],
			{ stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
		);
		child.stdout?.on("data", pushOutput);
		child.stderr?.on("data", pushOutput);
		child.once("exit", (code) => {
			exited = true;
			exitCode = code;
		});
		child.once("error", (err) => {
			exited = true;
			exitCode = 1;
			pushOutput(err.message);
		});

		const deadline = Date.now() + 180_000;
		while (Date.now() < deadline) {
			const health = await checkLocalProviderHealth({ providerId: "strata" });
			if (health.online) {
				return { ok: true, ...health };
			}
			if (exited && exitCode !== 0 && exitCode !== null) {
				return {
					ok: false,
					online: false,
					providerId: "strata",
					baseUrl: DEFAULT_BASE_URLS.strata,
					models: [],
					error:
						recentLines.at(-1) ||
						`Strata launcher exited with code ${exitCode}.`,
				};
			}
			await sleep(1_500);
		}
		const finalHealth = await checkLocalProviderHealth({ providerId: "strata" });
		return {
			ok: finalHealth.online,
			...finalHealth,
			error: finalHealth.online
				? undefined
				: "Strata is still loading the 68 GB model — wait a moment and click Refresh.",
		};
	}

	return {
		ok: false,
		online: false,
		providerId,
		baseUrl: "",
		models: [],
		error: "Unsupported local provider.",
	};
}

export async function stopLocalProvider(input: {
	providerId: string;
}): Promise<UnloadLocalProviderResult> {
	const providerId = input.providerId.trim().toLowerCase();
	if (providerId === "lmstudio") {
		await unloadLocalProvider({ providerId: "lmstudio" }).catch(() => undefined);
		await runExecFile(resolveLmsBinary(), ["server", "stop"], 8_000);
		return { ok: true };
	}
	if (providerId === "strata") {
		if (!existsSync(STRATA_STOP_SCRIPT)) {
			return {
				ok: false,
				reason: `Strata stop script not found at ${STRATA_STOP_SCRIPT}.`,
			};
		}
		const result = await runExecFile(
			"powershell.exe",
			["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", STRATA_STOP_SCRIPT],
			15_000,
		);
		return result.ok
			? { ok: true }
			: { ok: false, reason: result.error?.message ?? "Failed to stop Strata." };
	}
	return { ok: true, skipped: true };
}
