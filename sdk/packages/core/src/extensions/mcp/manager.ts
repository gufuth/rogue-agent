import { createHash } from "node:crypto";
import {
	isMcpTimeoutConfigured,
	resolveMcpTimeoutSeconds,
} from "@cline/shared";
import type {
	McpConnectionStatus,
	McpManager,
	McpManagerOptions,
	McpServerClient,
	McpServerRegistration,
	McpServerSnapshot,
	McpToolCallRequest,
	McpToolCallResult,
	McpToolDescriptor,
} from "./types";

const DEFAULT_TOOLS_CACHE_TTL_MS = 5000;
const HEALTH_PING_INTERVAL_MS = 30_000;
const FAST_CRASH_THRESHOLD_MS = 2_000;
const RESTART_BASE_DELAY_MS = 500;
const RESTART_MAX_DELAY_MS = 8_000;
const MAX_RESTART_ATTEMPTS = 5;

type ManagedServerState = {
	registration: McpServerRegistration;
	client?: McpServerClient;
	status: McpConnectionStatus;
	lastError?: string;
	updatedAt: number;
	lastConnectedAt?: number;
	restartAttempts: number;
	schemaHash?: string;
	toolCache?: readonly McpToolDescriptor[];
	toolCacheUpdatedAt?: number;
};

function computeToolSchemaHash(tools: readonly McpToolDescriptor[]): string {
	const canonical = [...tools]
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((t) => ({
			name: t.name,
			description: t.description ?? "",
			inputSchema: t.inputSchema ?? null,
		}));
	return createHash("sha256")
		.update(JSON.stringify(canonical))
		.digest("hex");
}

function isReadOnlyMcpToolName(toolName: string): boolean {
	const trimmed = toolName.trim();
	if (
		/(^|[_-])(delete|remove|write|update|create|put|post|patch|drop|kill|stop|exec|run|checkout|checkin)($|[_-])/i.test(
			trimmed,
		)
	) {
		return false;
	}
	return /^(get|list|read|search|find|fetch|query|describe|inspect|check|status|ping|health|view|show|lookup)($|[_-])/i.test(
		trimmed,
	);
}

function isMcpTransportError(error: unknown): boolean {
	const msg = error instanceof Error ? error.message : String(error);
	return /disconnect|closed|exit|eof|epipe|broken pipe|econnreset|not connected|terminated|timeout|timed out/i.test(
		msg,
	);
}

function computeJitteredBackoffMs(
	attempt: number,
	baseMs = RESTART_BASE_DELAY_MS,
	maxMs = RESTART_MAX_DELAY_MS,
): number {
	const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
	const jitter = 0.8 + Math.random() * 0.4;
	return Math.round(exp * jitter);
}

function nowMs(): number {
	return Date.now();
}

function cloneTools(
	tools: readonly McpToolDescriptor[],
): readonly McpToolDescriptor[] {
	return tools.map((tool) => ({
		name: tool.name,
		description: tool.description,
		inputSchema: tool.inputSchema,
	}));
}

export class InMemoryMcpManager implements McpManager {
	private readonly toolsCacheTtlMs: number;
	private readonly healthPingIntervalMs: number;
	private readonly restartBaseDelayMs: number;
	private readonly clientFactory: McpManagerOptions["clientFactory"];
	private readonly servers = new Map<string, ManagedServerState>();
	private readonly operationLocks = new Map<string, Promise<void>>();
	private healthPingTimer: ReturnType<typeof setInterval> | undefined;

	constructor(
		options: McpManagerOptions & {
			healthPingIntervalMs?: number;
			restartBaseDelayMs?: number;
		},
	) {
		this.clientFactory = options.clientFactory;
		this.toolsCacheTtlMs =
			options.toolsCacheTtlMs ?? DEFAULT_TOOLS_CACHE_TTL_MS;
		this.healthPingIntervalMs =
			options.healthPingIntervalMs ?? HEALTH_PING_INTERVAL_MS;
		this.restartBaseDelayMs =
			options.restartBaseDelayMs ?? RESTART_BASE_DELAY_MS;
	}

	async registerServer(registration: McpServerRegistration): Promise<void> {
		await this.runExclusive(registration.name, async () => {
			const existing = this.servers.get(registration.name);
			if (!existing) {
				this.servers.set(registration.name, {
					registration: { ...registration },
					status: "disconnected",
					updatedAt: nowMs(),
					restartAttempts: 0,
				});
				return;
			}

			const didTransportChange =
				JSON.stringify(existing.registration.transport) !==
				JSON.stringify(registration.transport);
			// A client snapshots the timeout at construction. Preserve an
			// unconfigured or malformed value as distinct from an explicit default
			// because stdio initialize uses its default connect budget only when
			// the timeout is not explicitly configured.
			const didTimeoutChange =
				isMcpTimeoutConfigured(existing.registration.timeoutSeconds) !==
					isMcpTimeoutConfigured(registration.timeoutSeconds) ||
				resolveMcpTimeoutSeconds(existing.registration.timeoutSeconds) !==
					resolveMcpTimeoutSeconds(registration.timeoutSeconds);
			const becameDisabled =
				existing.registration.disabled !== true &&
				registration.disabled === true;
			existing.registration = { ...registration };
			existing.updatedAt = nowMs();

			if (didTransportChange || didTimeoutChange || becameDisabled) {
				await this.disconnectState(existing);
				existing.client = undefined;
				existing.toolCache = undefined;
				existing.toolCacheUpdatedAt = undefined;
			}
		});
	}

	async unregisterServer(serverName: string): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			await this.disconnectState(state);
			this.servers.delete(serverName);
			if (this.servers.size === 0 && this.healthPingTimer) {
				clearInterval(this.healthPingTimer);
				this.healthPingTimer = undefined;
			}
		});
	}

	async connectServer(serverName: string): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			await this.connectState(state);
		});
	}

	async disconnectServer(serverName: string): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			await this.disconnectState(state);
		});
	}

	async setServerDisabled(
		serverName: string,
		disabled: boolean,
	): Promise<void> {
		await this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			state.registration = {
				...state.registration,
				disabled,
			};
			state.updatedAt = nowMs();
			if (disabled) {
				await this.disconnectState(state);
				// Wave 14: a switched-off server no longer offers its old tools.
				state.client = undefined;
				state.toolCache = undefined;
				state.toolCacheUpdatedAt = undefined;
			}
		});
	}

	listServers(): readonly McpServerSnapshot[] {
		return [...this.servers.values()]
			.map((state) => ({
				name: state.registration.name,
				status: state.status,
				disabled: state.registration.disabled === true,
				lastError: state.lastError,
				toolCount: state.toolCache?.length ?? 0,
				updatedAt: state.updatedAt,
				metadata: state.registration.metadata,
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async listTools(serverName: string): Promise<readonly McpToolDescriptor[]> {
		const state = this.requireServer(serverName);
		if (state.registration.disabled === true) {
			return [];
		}
		const fetchedAt = state.toolCacheUpdatedAt ?? 0;
		if (state.toolCache && nowMs() - fetchedAt <= this.toolsCacheTtlMs) {
			return state.toolCache;
		}
		return this.refreshTools(serverName);
	}

	async refreshTools(
		serverName: string,
	): Promise<readonly McpToolDescriptor[]> {
		return this.runExclusive(serverName, async () => {
			const state = this.requireServer(serverName);
			const client = await this.ensureConnectedClient(state);
			const tools = await client.listTools();
			const cloned = cloneTools(tools);
			const nextHash = computeToolSchemaHash(cloned);
			if (state.schemaHash && state.schemaHash !== nextHash) {
				state.lastError = `MCP server "${serverName}" tool schemas changed after refresh; verify tool arguments.`;
			}
			state.schemaHash = nextHash;
			state.toolCache = cloned;
			state.toolCacheUpdatedAt = nowMs();
			state.updatedAt = nowMs();
			return cloned;
		});
	}

	async callTool(request: McpToolCallRequest): Promise<McpToolCallResult> {
		return this.runExclusive(request.serverName, async () => {
			const state = this.requireServer(request.serverName);
			const client = await this.ensureConnectedClient(state);
			state.updatedAt = nowMs();
			try {
				const out = await client.callTool({
					name: request.toolName,
					arguments: request.arguments,
					context: request.context,
				});
				if (
					state.lastConnectedAt &&
					nowMs() - state.lastConnectedAt >= FAST_CRASH_THRESHOLD_MS
				) {
					state.restartAttempts = 0;
				}
				return out;
			} catch (error) {
				if (
					!isReadOnlyMcpToolName(request.toolName) ||
					!isMcpTransportError(error)
				) {
					throw error;
				}
				const priorHash = state.schemaHash;
				await this.reconnectStateWithBackoff(state);
				const refreshedClient = await this.ensureConnectedClient(state);
				const refreshedTools = cloneTools(await refreshedClient.listTools());
				const refreshedHash = computeToolSchemaHash(refreshedTools);
				state.toolCache = refreshedTools;
				state.toolCacheUpdatedAt = nowMs();
				state.schemaHash = refreshedHash;
				if (priorHash && priorHash !== refreshedHash) {
					throw new Error(
						`MCP server "${request.serverName}" tool schemas changed on reconnect; re-check tool definition before calling "${request.toolName}".`,
					);
				}
				return refreshedClient.callTool({
					name: request.toolName,
					arguments: request.arguments,
					context: request.context,
				});
			}
		});
	}

	async dispose(): Promise<void> {
		if (this.healthPingTimer) {
			clearInterval(this.healthPingTimer);
			this.healthPingTimer = undefined;
		}
		const names = [...this.servers.keys()];
		// One wedged server (e.g. a stdio child that never exits) must not stop
		// the remaining servers from being disconnected.
		const errors: unknown[] = [];
		for (const name of names) {
			try {
				await this.unregisterServer(name);
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length > 0) {
			throw new AggregateError(errors, "MCP manager dispose failed");
		}
	}

	private async ensureConnectedClient(
		state: ManagedServerState,
	): Promise<McpServerClient> {
		await this.connectState(state);
		if (!state.client) {
			throw new Error(
				`MCP server "${state.registration.name}" does not have an initialized client.`,
			);
		}
		return state.client;
	}

	private async connectState(state: ManagedServerState): Promise<void> {
		if (state.registration.disabled) {
			throw new Error(
				`MCP server "${state.registration.name}" is disabled and cannot be connected.`,
			);
		}
		if (state.status === "connected" && state.client) {
			return;
		}
		state.status = "connecting";
		state.updatedAt = nowMs();
		let client = state.client;
		try {
			client ??= await this.clientFactory(state.registration);
			// Ownership transfers before connect: a failed initialize must still
			// be reachable for cleanup, retry, and manager disposal.
			state.client = client;
			await client.connect();
			state.status = "connected";
			state.lastError = undefined;
			state.lastConnectedAt = nowMs();
			state.updatedAt = nowMs();
			this.ensureHealthPingRunning();
		} catch (error) {
			await client?.disconnect().catch(() => {});
			state.status = "disconnected";
			state.lastError = error instanceof Error ? error.message : String(error);
			state.updatedAt = nowMs();
			throw error;
		}
	}

	private ensureHealthPingRunning(): void {
		if (this.healthPingTimer || this.healthPingIntervalMs <= 0) {
			return;
		}
		const timer = setInterval(() => {
			for (const [name, state] of this.servers) {
				if (state.status !== "connected" || state.registration.disabled) {
					continue;
				}
				void this.runExclusive(name, async () => {
					const current = this.servers.get(name);
					if (!current || current.status !== "connected" || !current.client) {
						return;
					}
					try {
						await current.client.listTools();
						if (
							current.lastConnectedAt &&
							nowMs() - current.lastConnectedAt >= FAST_CRASH_THRESHOLD_MS
						) {
							current.restartAttempts = 0;
						}
					} catch {
						await this.reconnectStateWithBackoff(current).catch(() => {});
					}
				});
			}
		}, this.healthPingIntervalMs);
		if (typeof timer.unref === "function") {
			timer.unref();
		}
		this.healthPingTimer = timer;
	}

	private async reconnectStateWithBackoff(
		state: ManagedServerState,
	): Promise<void> {
		const uptimeMs = state.lastConnectedAt
			? nowMs() - state.lastConnectedAt
			: Number.POSITIVE_INFINITY;
		if (uptimeMs >= FAST_CRASH_THRESHOLD_MS) {
			state.restartAttempts = 0;
		} else if (state.restartAttempts >= MAX_RESTART_ATTEMPTS) {
			throw new Error(
				`MCP server "${state.registration.name}" crashed too quickly (${uptimeMs}ms) after ${MAX_RESTART_ATTEMPTS} restart attempts.`,
			);
		}

		let lastError: unknown;
		while (state.restartAttempts < MAX_RESTART_ATTEMPTS) {
			const delayMs = computeJitteredBackoffMs(
				state.restartAttempts,
				this.restartBaseDelayMs,
			);
			state.restartAttempts += 1;
			await new Promise((resolve) => setTimeout(resolve, delayMs));
			await this.disconnectState(state).catch(() => {});
			state.client = undefined;
			try {
				await this.connectState(state);
				return;
			} catch (error) {
				lastError = error;
			}
		}
		throw lastError instanceof Error
			? lastError
			: new Error(
					`MCP server "${state.registration.name}" failed to reconnect after ${MAX_RESTART_ATTEMPTS} attempts.`,
				);
	}

	private async disconnectState(state: ManagedServerState): Promise<void> {
		if (!state.client) {
			state.status = "disconnected";
			state.updatedAt = nowMs();
			return;
		}

		try {
			await state.client.disconnect();
		} finally {
			state.status = "disconnected";
			state.updatedAt = nowMs();
		}
	}

	private requireServer(serverName: string): ManagedServerState {
		const state = this.servers.get(serverName);
		if (!state) {
			throw new Error(`Unknown MCP server: ${serverName}`);
		}
		return state;
	}

	private async runExclusive<T>(
		serverName: string,
		operation: () => Promise<T>,
	): Promise<T> {
		const previous = this.operationLocks.get(serverName) ?? Promise.resolve();
		let releaseCurrent: (() => void) | undefined;
		const current = new Promise<void>((resolve) => {
			releaseCurrent = resolve;
		});
		const queued = previous.catch(() => undefined).then(() => current);
		this.operationLocks.set(serverName, queued);

		await previous.catch(() => undefined);
		try {
			return await operation();
		} finally {
			releaseCurrent?.();
			const lock = this.operationLocks.get(serverName);
			if (lock === queued) {
				this.operationLocks.delete(serverName);
			}
		}
	}
}
