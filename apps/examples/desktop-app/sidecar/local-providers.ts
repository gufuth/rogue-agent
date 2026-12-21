import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface LocalProviderModelInfo {
	id: string;
	contextLength?: number;
	loaded?: boolean;
	quantization?: string;
	supportsVision?: boolean;
	supportsToolUse?: boolean;
	supportsReasoning?: boolean;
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

const DEFAULT_STRATA_START_SCRIPT = "G:\\AI\\Scripts\\start_strata.ps1";
const DEFAULT_STRATA_STOP_SCRIPT = "G:\\AI\\Scripts\\stop_strata.ps1";
const STRATA_IDLE_UNLOAD_MS = 5 * 60 * 1000;

function resolveStrataStartScript(): string {
	return process.env.ROGUE_STRATA_START_SCRIPT?.trim() || DEFAULT_STRATA_START_SCRIPT;
}

function resolveStrataStopScript(): string {
	return process.env.ROGUE_STRATA_STOP_SCRIPT?.trim() || DEFAULT_STRATA_STOP_SCRIPT;
}

let localGpuQueue: Promise<unknown> = Promise.resolve();
const activeLaunchers = new Map<string, ReturnType<typeof spawn>>();
const ownedLocalProviders = new Set<string>();
let strataIdleTimer: NodeJS.Timeout | undefined;
let strataBusyChecker: (() => boolean) | undefined;

export function setStrataBusyChecker(checker: (() => boolean) | undefined): void {
	strataBusyChecker = checker;
}

function enqueueProviderOp<T>(_providerId: string, fn: () => Promise<T>): Promise<T> {
	const next = localGpuQueue.then(fn, fn);
	localGpuQueue = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

export function touchOwnedLocalProviderActivity(providerId: string): void {
	const id = providerId.trim().toLowerCase();
	if (id !== "strata" || !ownedLocalProviders.has("strata")) {
		return;
	}
	if (strataIdleTimer) {
		clearTimeout(strataIdleTimer);
	}
	strataIdleTimer = setTimeout(() => {
		strataIdleTimer = undefined;
		if (!ownedLocalProviders.has("strata")) return;
		if (strataBusyChecker?.()) {
			touchOwnedLocalProviderActivity("strata");
			return;
		}
		void stopLocalProvider({ providerId: "strata" }).catch(() => undefined);
	}, STRATA_IDLE_UNLOAD_MS);
	strataIdleTimer.unref?.();
}

export async function shutdownOwnedLocalProviders(): Promise<void> {
	if (strataIdleTimer) {
		clearTimeout(strataIdleTimer);
		strataIdleTimer = undefined;
	}
	for (const [key, child] of activeLaunchers.entries()) {
		try {
			child.kill();
		} catch {
			// ignore
		}
		activeLaunchers.delete(key);
	}
	if (ownedLocalProviders.has("strata")) {
		await stopLocalProvider({ providerId: "strata" }).catch(() => undefined);
	}
	if (ownedLocalProviders.has("lmstudio")) {
		await unloadLocalProvider({ providerId: "lmstudio" }).catch(() => undefined);
	}
}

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
	lmstudio: "http://127.0.0.1:1234/v1",
	strata: "http://127.0.0.1:8080/v1",
};

function normalizeLoopbackBaseUrl(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.hostname.toLowerCase() === "localhost") {
			parsed.hostname = "127.0.0.1";
			return trimTrailingSlashes(parsed.toString());
		}
		return trimTrailingSlashes(rawUrl);
	} catch {
		return trimTrailingSlashes(rawUrl);
	}
}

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
		// LM Studio 0.4.0+ exposes /api/v1/models with loaded_instances + capabilities
		try {
			const v1Res = await fetch(`${origin}/api/v1/models`, {
				method: "GET",
				signal: AbortSignal.timeout(3_000),
			});
			if (v1Res.ok) {
				const v1Payload = (await v1Res.json()) as {
					models?: Array<{
						key?: string;
						id?: string;
						type?: string;
						max_context_length?: number;
						quantization?: { name?: string } | string;
						capabilities?: {
							vision?: boolean;
							trained_for_tool_use?: boolean;
							reasoning?: boolean;
						};
						loaded_instances?: Array<{
							id?: string;
							config?: { context_length?: number };
						}>;
					}>;
				};
				if (Array.isArray(v1Payload?.models)) {
					const models: LocalProviderModelInfo[] = v1Payload.models
						.filter((item) => {
							const id = item?.key || item?.id;
							return typeof id === "string" && id.trim().length > 0 && item?.type !== "embedding";
						})
						.map((item) => {
							const loaded = Array.isArray(item.loaded_instances) && item.loaded_instances.length > 0;
							const loadedCtx = item.loaded_instances?.[0]?.config?.context_length;
							const qName =
								typeof item.quantization === "string"
									? item.quantization
									: item.quantization?.name;
							return {
								id: String(item.loaded_instances?.[0]?.id || item.key || item.id),
								loaded,
								quantization: typeof qName === "string" && qName.trim() ? qName.trim() : undefined,
								supportsVision:
									typeof item.capabilities?.vision === "boolean"
										? item.capabilities.vision
										: undefined,
								supportsToolUse:
									typeof item.capabilities?.trained_for_tool_use === "boolean"
										? item.capabilities.trained_for_tool_use
										: undefined,
								supportsReasoning:
									typeof item.capabilities?.reasoning === "boolean"
										? item.capabilities.reasoning
										: undefined,
								contextLength:
									typeof loadedCtx === "number"
										? loadedCtx
										: typeof item.max_context_length === "number"
											? Math.min(item.max_context_length, 32_768)
											: undefined,
							};
						});
					return {
						providerId: "lmstudio",
						baseUrl,
						online: true,
						latencyMs: Date.now() - startedAt,
						models,
					};
				}
			}
		} catch {
			// Fall back to /api/v0/models on older LM Studio versions.
		}

		const res = await fetch(`${origin}/api/v0/models`, {
			method: "GET",
			signal: AbortSignal.timeout(3_000),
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
	const baseUrl = normalizeLoopbackBaseUrl(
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

	let strataSlotCtx: number | undefined;
	let strataVision: boolean | undefined;
	if (providerId === "strata") {
		try {
			const origin = new URL(baseUrl).origin;
			const [propsRes, slotsRes] = await Promise.all([
				fetch(`${origin}/props`, { method: "GET", signal: AbortSignal.timeout(800) }).catch(() => undefined),
				fetch(`${origin}/slots`, { method: "GET", signal: AbortSignal.timeout(800) }).catch(() => undefined),
			]);
			if (propsRes?.ok) {
				const propsJson = (await propsRes.json()) as {
					default_generation_settings?: { n_ctx?: number };
					modalities?: { vision?: boolean };
				};
				if (typeof propsJson?.default_generation_settings?.n_ctx === "number") {
					strataSlotCtx = propsJson.default_generation_settings.n_ctx;
				}
				if (typeof propsJson?.modalities?.vision === "boolean") {
					strataVision = propsJson.modalities.vision;
				}
			}
			if (slotsRes?.ok) {
				const slotsJson = (await slotsRes.json()) as Array<{ n_ctx?: number }>;
				if (Array.isArray(slotsJson) && typeof slotsJson[0]?.n_ctx === "number") {
					strataSlotCtx = slotsJson[0].n_ctx;
				}
			}
		} catch {
			// Best-effort llama.cpp /props and /slots discovery.
		}
	}

	try {
		const res = await fetch(`${baseUrl}/models`, {
			method: "GET",
			signal: AbortSignal.timeout(3_000),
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
								: providerId === "strata" && typeof strataSlotCtx === "number"
									? strataSlotCtx
									: typeof item.max_context_length === "number"
										? providerId === "lmstudio"
											? Math.min(item.max_context_length, 32_768)
											: item.max_context_length
										: typeof item.context_length === "number"
											? providerId === "lmstudio"
												? Math.min(item.context_length, 32_768)
												: item.context_length
											: undefined,
						...(providerId === "strata" && strataVision !== undefined
							? { supportsVision: strataVision }
							: {}),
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
	return enqueueProviderOp(input.providerId, () => unloadLocalProviderUnlocked(input));
}

async function unloadLocalProviderUnlocked(input: {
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
	try {
		const origin = new URL(normalizeLoopbackBaseUrl(DEFAULT_BASE_URLS.lmstudio)).origin;
		const v1Res = await fetch(`${origin}/api/v1/models`, {
			method: "GET",
			signal: AbortSignal.timeout(3_000),
		});
		if (v1Res.ok) {
			const payload = (await v1Res.json()) as {
				models?: Array<{
					loaded_instances?: Array<{ id?: string }>;
				}>;
			};
			const instanceIds = (payload.models ?? [])
				.flatMap((m) => m.loaded_instances ?? [])
				.map((inst) => inst.id)
				.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
			if (instanceIds.length === 0) {
				return { ok: true };
			}
			const responses = await Promise.all(
				instanceIds.map((instance_id) =>
					fetch(`${origin}/api/v1/models/unload`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ instance_id }),
						signal: AbortSignal.timeout(5_000),
					}),
				),
			);
			if (responses.every((r) => r.ok)) {
				return { ok: true };
			}
		}
	} catch {
		// Fall back to lms CLI unload below.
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
	return enqueueProviderOp(input.providerId, async () => {
		const providerId = input.providerId.trim().toLowerCase();
		const current = await checkLocalProviderHealth({ providerId });
		if (current.online) {
			if (providerId === "strata") {
				touchOwnedLocalProviderActivity("strata");
			}
			return { ok: true, ...current };
		}

		if (providerId === "lmstudio") {
			if (ownedLocalProviders.has("strata")) {
				await stopLocalProviderUnlocked({ providerId: "strata" }).catch(() => undefined);
			}
			const lmsStartRes = await runExecFile(
				resolveLmsBinary(),
				["server", "start", "--port", "1234"],
				15_000,
			);
			if (!lmsStartRes.ok && lmsStartRes.error?.code === "ENOENT") {
				return {
					ok: false,
					online: false,
					providerId: "lmstudio",
					baseUrl: DEFAULT_BASE_URLS.lmstudio,
					models: [],
					error: "LM Studio CLI (lms) not found. Open LM Studio and start its local server on port 1234.",
				};
			}
			const deadline = Date.now() + 12_000;
			while (Date.now() < deadline) {
				const health = await checkLocalProviderHealth({ providerId: "lmstudio" });
				if (health.online) {
					ownedLocalProviders.add("lmstudio");
					return { ok: true, ...health };
				}
				await sleep(600);
			}
			const finalHealth = await checkLocalProviderHealth({ providerId: "lmstudio" });
			if (finalHealth.online) {
				ownedLocalProviders.add("lmstudio");
			}
			return {
				ok: finalHealth.online,
				...finalHealth,
				error: finalHealth.online
					? undefined
					: finalHealth.error || "LM Studio did not respond on 127.0.0.1:1234.",
			};
		}

		if (providerId === "strata") {
			const startScript = resolveStrataStartScript();
			if (!existsSync(startScript)) {
				return {
					ok: false,
					online: false,
					providerId: "strata",
					baseUrl: DEFAULT_BASE_URLS.strata,
					models: [],
					error: `Strata launcher script not found at ${startScript}.`,
				};
			}
			const unloadRes = await unloadLocalProviderUnlocked({ providerId: "lmstudio" });
			if (!unloadRes.ok && !unloadRes.skipped) {
				return {
					ok: false,
					online: false,
					providerId: "strata",
					baseUrl: DEFAULT_BASE_URLS.strata,
					models: [],
					error:
						unloadRes.reason ||
						"Could not unload LM Studio before starting Strata. Close LM Studio models first.",
				};
			}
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
				["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", startScript],
				{ stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
			);
			activeLaunchers.set("strata", child);
			child.stdout?.on("data", pushOutput);
			child.stderr?.on("data", pushOutput);
			child.once("exit", (code) => {
				exited = true;
				exitCode = code;
				if (activeLaunchers.get("strata") === child) {
					activeLaunchers.delete("strata");
				}
			});
			child.once("error", (err) => {
				exited = true;
				exitCode = 1;
				pushOutput(err.message);
				if (activeLaunchers.get("strata") === child) {
					activeLaunchers.delete("strata");
				}
			});

			try {
				const deadline = Date.now() + 180_000;
				while (Date.now() < deadline) {
					const health = await checkLocalProviderHealth({ providerId: "strata" });
					if (health.online) {
						ownedLocalProviders.add("strata");
						touchOwnedLocalProviderActivity("strata");
						return { ok: true, ...health };
					}
					if (exited && exitCode !== 0) {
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
				if (finalHealth.online) {
					ownedLocalProviders.add("strata");
					touchOwnedLocalProviderActivity("strata");
					return { ok: true, ...finalHealth };
				}
				if (process.platform === "win32" && child.pid) {
					try {
						spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
							stdio: "ignore",
							windowsHide: true,
						});
					} catch {
						// ignore
					}
				} else {
					try {
						child.kill();
					} catch {
						// ignore
					}
				}
				return {
					ok: false,
					...finalHealth,
					error: "Strata timed out while loading — check your GPU/RAM headroom and try again.",
				};
			} finally {
				if (activeLaunchers.get("strata") === child) {
					activeLaunchers.delete("strata");
				}
			}
		}

		return {
			ok: false,
			online: false,
			providerId,
			baseUrl: "",
			models: [],
			error: "Unsupported local provider.",
		};
	});
}

export async function stopLocalProvider(input: {
	providerId: string;
}): Promise<UnloadLocalProviderResult> {
	return enqueueProviderOp(input.providerId, () => stopLocalProviderUnlocked(input));
}

async function stopLocalProviderUnlocked(input: {
	providerId: string;
}): Promise<UnloadLocalProviderResult> {
	const providerId = input.providerId.trim().toLowerCase();
	if (providerId === "lmstudio") {
		ownedLocalProviders.delete("lmstudio");
		await unloadLocalProviderUnlocked({ providerId: "lmstudio" }).catch(() => undefined);
		const stopRes = await runExecFile(resolveLmsBinary(), ["server", "stop"], 8_000);
		return stopRes.ok
			? { ok: true }
			: { ok: false, reason: stopRes.error?.message ?? "Failed to stop LM Studio." };
	}
	if (providerId === "strata") {
		ownedLocalProviders.delete("strata");
		if (strataIdleTimer) {
			clearTimeout(strataIdleTimer);
			strataIdleTimer = undefined;
		}
		const inFlight = activeLaunchers.get("strata");
		if (inFlight) {
			try {
				inFlight.kill();
			} catch {
				// ignore
			}
			activeLaunchers.delete("strata");
		}
		const stopScript = resolveStrataStopScript();
		if (!existsSync(stopScript)) {
			return {
				ok: false,
				reason: `Strata stop script not found at ${stopScript}.`,
			};
		}
		const result = await runExecFile(
			"powershell.exe",
			["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", stopScript],
			15_000,
		);
		return result.ok
			? { ok: true }
			: { ok: false, reason: result.error?.message ?? "Failed to stop Strata." };
	}
	return { ok: true, skipped: true };
}
