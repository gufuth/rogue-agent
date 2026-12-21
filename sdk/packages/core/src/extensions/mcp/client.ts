import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import {
	type AgentToolContext,
	formatMcpTimeoutErrorMessage,
	isMcpTimeoutConfigured,
} from "@cline/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
	createMcpOAuthClientInformation,
	createMcpOAuthProviderContext,
	createMcpSdkTransport,
	isMcpUnauthorizedError,
	type McpOAuthProviderContext,
} from "./oauth";
import { augmentMcpTimeoutError, resolveMcpRequestTimeoutMs } from "./timeout";
import { planStdioSpawn } from "./windows-launcher";
import type {
	McpServerClient,
	McpServerClientFactory,
	McpServerRegistration,
	McpToolCallResult,
	McpToolDescriptor,
} from "./types";

type JsonRpcRequest = {
	jsonrpc: "2.0";
	id: number;
	method: string;
	params?: Record<string, unknown>;
};

type JsonRpcMessage = {
	jsonrpc?: "2.0";
	id?: number;
	method?: string;
	result?: unknown;
	error?: {
		code?: number;
		message?: string;
		data?: unknown;
	};
};

const MCP_PROTOCOL_VERSION = "2024-11-05";
// Initialize budget when no timeout is configured. This wait sits on the
// session-create critical path, which the hub caps at 30s
// (HUB_DEFAULT_COMMAND_TIMEOUT_MS), and connect() may spend it twice (newline
// then Content-Length framing), so the doubled total MUST stay under that cap
// with headroom or a hung server takes the whole session down with it. 10s
// covers the launchers marketplace servers actually use: `npx`/`uvx` through
// cmd.exe on Windows routinely take 3-6s to reach initialize even with a warm
// cache (a 3s budget silently dropped every such server from the session),
// while the worst case (~20s per server, probed in parallel) still clears
// the hub deadline. Servers slower than this (JVM-based ones like Oracle
// SQLcl, a package download on first run) need an explicit `timeout`, which
// overrides this in either direction. Dead commands still fail fast through
// the spawn error/exit path; only an alive-but-silent server waits out this
// budget.
export const DEFAULT_MCP_CONNECT_TIMEOUT_MS = 10_000;
// Connect budget for remote (SSE/streamable HTTP) servers when no timeout is
// configured. Like the stdio initialize budget above, connect runs on the
// session-create critical path capped by the hub at 30s
// (HUB_DEFAULT_COMMAND_TIMEOUT_MS). Without its own budget an unreachable
// server spends the full request timeout (60s by default, with the SSE
// transport stuck in a reconnect loop), stalling session.create past the hub
// deadline and tearing the whole session down. 10s is generous for a healthy
// remote handshake (DNS, TLS, OAuth discovery) while staying far from the hub
// cap; servers connect in parallel. An explicit `timeout` overrides this in
// either direction.
export const DEFAULT_HTTP_MCP_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_HTTP_MCP_REDIRECT_URL =
	"http://127.0.0.1:1456/mcp/oauth/callback";
const STDIO_MCP_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 250;
const STDIO_MCP_FORCED_SHUTDOWN_TIMEOUT_MS = 2_000;

function toErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function settlesWithin(
	promise: Promise<void>,
	timeoutMs: number,
): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (result: boolean) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timeout);
			resolve(result);
		};
		const timeout = setTimeout(() => finish(false), timeoutMs);
		timeout.unref();
		promise.then(
			() => finish(true),
			() => finish(true),
		);
	});
}

/**
 * Both stdio framings were tried during connect and both failed. When the two
 * attempts failed the same way (typically both timed out), the shared message
 * is the whole story and the newline error is rethrown unchanged; otherwise
 * each framing's error is named so neither diagnostic is lost.
 */
function combineInitializeErrors(
	serverName: string,
	newlineError: unknown,
	framedError: unknown,
): Error {
	const newlineMessage = toErrorMessage(newlineError);
	const framedMessage = toErrorMessage(framedError);
	if (newlineMessage === framedMessage) {
		return newlineError instanceof Error
			? newlineError
			: new Error(newlineMessage);
	}
	return new Error(
		`MCP server "${serverName}" failed to initialize. ` +
			`Newline-delimited attempt: ${newlineMessage} ` +
			`Content-Length framed attempt: ${framedMessage}`,
	);
}

function encodeNewlineMessage(message: Record<string, unknown>): Buffer {
	return Buffer.from(`${JSON.stringify(message)}\n`, "utf8");
}

function encodeFramedMessage(message: Record<string, unknown>): Buffer {
	const body = Buffer.from(JSON.stringify(message), "utf8");
	return Buffer.concat([
		Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "utf8"),
		body,
	]);
}

type StdioProtocolMode = "newline" | "framed";

/** Wave 14: most input held for one unfinished message from an MCP server. */
export const MCP_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
export const MCP_MAX_HEADER_BYTES = 16 * 1024;

/**
 * Parser for Content-Length framed stdio messages. Exported for tests.
 *
 * `Content-Length` counts UTF-8 bytes, not characters, so this works on raw
 * bytes: buffer, find the ASCII header, slice exactly N bytes, and only then
 * decode. Decoding first and slicing by string length stalls on (or eats part
 * of the next frame after) any body with accents, CJK text or emoji.
 */
export class FramedMessageParser {
	private buffer: Buffer = Buffer.alloc(0);

	push(chunk: Buffer): string[] {
		this.buffer =
			this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
		const messages: string[] = [];
		while (true) {
			const separatorIndex = this.buffer.indexOf("\r\n\r\n");
			if (separatorIndex < 0) {
				if (this.buffer.length > MCP_MAX_HEADER_BYTES) {
					throw new Error(
						"Invalid MCP stdio frame: header is too large without an end.",
					);
				}
				break;
			}
			const headerText = this.buffer.toString("latin1", 0, separatorIndex);
			const contentLengthMatch = headerText.match(
				/(?:^|\r\n)Content-Length:\s*(\d+)(?:\r\n|$)/i,
			);
			if (!contentLengthMatch) {
				throw new Error(
					"Invalid MCP stdio frame: missing Content-Length header.",
				);
			}
			const contentLength = Number.parseInt(contentLengthMatch[1], 10);
			if (!(contentLength <= MCP_MAX_MESSAGE_BYTES)) {
				throw new Error(
					`Invalid MCP stdio frame: message of ${contentLengthMatch[1]} bytes is too large.`,
				);
			}
			const bodyStart = separatorIndex + 4;
			const bodyEnd = bodyStart + contentLength;
			if (this.buffer.length < bodyEnd) {
				break;
			}
			messages.push(this.buffer.toString("utf8", bodyStart, bodyEnd));
			this.buffer = this.buffer.subarray(bodyEnd);
		}
		return messages;
	}
}

export class NewlineMessageParser {
	private buffer = "";
	private readonly decoder = new StringDecoder("utf8");

	push(chunk: Buffer): string[] {
		this.buffer += this.decoder.write(chunk);
		const messages: string[] = [];

		while (true) {
			const newlineIndex = this.buffer.indexOf("\n");
			if (newlineIndex < 0) {
				if (this.buffer.length > MCP_MAX_MESSAGE_BYTES) {
					throw new Error(
						"Invalid MCP stdio message: a line is too large without an end.",
					);
				}
				break;
			}
			const line = this.buffer.slice(0, newlineIndex).trim();
			this.buffer = this.buffer.slice(newlineIndex + 1);
			if (line.length > 0) {
				messages.push(line);
			}
		}

		return messages;
	}
}

class StdioMcpClient implements McpServerClient {
	private readonly registration: McpServerRegistration;
	private process?: ChildProcessWithoutNullStreams;
	private processClose?: Promise<void>;
	private nextRequestId = 1;
	private readonly pending = new Map<
		number,
		{
			resolve: (value: unknown) => void;
			reject: (error: Error) => void;
			timeout: ReturnType<typeof setTimeout>;
			signal?: AbortSignal;
			onAbort?: () => void;
		}
	>();
	private framedParser = new FramedMessageParser();
	private newlineParser = new NewlineMessageParser();
	private static readonly MAX_STDERR_LINES = 200;
	private stderrLines: string[] = [];
	private get stderrBuffer(): string {
		return this.stderrLines.join("\n").slice(-16_384);
	}
	// Set when a write to the current child's stdin failed; see spawnProcess.
	private stdinFailure: string | undefined;
	private stdinFailureTimer: ReturnType<typeof setTimeout> | undefined;
	private connected = false;
	private protocolMode: StdioProtocolMode = "newline";
	private readonly progressListeners = new Map<
		string | number,
		(progress: { progress: number; total?: number; message?: string }) => void
	>();
	private readonly requestTimeoutMs: number;
	private readonly connectAttemptTimeoutMs: number;

	constructor(registration: McpServerRegistration) {
		this.registration = registration;
		this.requestTimeoutMs = resolveMcpRequestTimeoutMs(
			registration.timeoutSeconds,
		);
		// Initialize gets its own default budget so slow-starting servers
		// connect out of the box; an explicit `timeout` overrides it in
		// either direction.
		this.connectAttemptTimeoutMs = isMcpTimeoutConfigured(
			registration.timeoutSeconds,
		)
			? this.requestTimeoutMs
			: DEFAULT_MCP_CONNECT_TIMEOUT_MS;
	}

	async connect(): Promise<void> {
		if (this.connected) {
			return;
		}
		if (this.registration.transport.type !== "stdio") {
			throw new Error(
				`Unsupported MCP transport for "${this.registration.name}": ${this.registration.transport.type}`,
			);
		}

		const initializeParams = {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: {},
			clientInfo: { name: "@cline/core", version: "0.0.0" },
		};
		await this.ensureAgentPluginDataDirectory();
		this.spawnProcess("newline");
		try {
			await this.request(
				"initialize",
				initializeParams,
				this.connectAttemptTimeoutMs,
			);
		} catch (newlineError) {
			await this.disconnect().catch(() => {});
			this.spawnProcess("framed");
			try {
				await this.request(
					"initialize",
					initializeParams,
					this.connectAttemptTimeoutMs,
				);
			} catch (framedError) {
				await this.disconnect().catch(() => {});
				throw combineInitializeErrors(
					this.registration.name,
					newlineError,
					framedError,
				);
			}
		}
		this.notify("notifications/initialized");
		this.connected = true;
	}

	/**
	 * Agent Plugin discovery is intentionally read-only. Create the plugin's
	 * persistent writable data directory only when its stdio server is about to
	 * launch, as required by the Agent Plugins MCP runtime contract.
	 */
	private async ensureAgentPluginDataDirectory(): Promise<void> {
		if (this.registration.metadata?.source !== "agent-plugin") {
			return;
		}
		const pluginDataPath = this.registration.metadata.pluginDataPath;
		if (typeof pluginDataPath !== "string" || pluginDataPath.length === 0) {
			return;
		}
		await mkdir(pluginDataPath, { recursive: true });
	}

	async disconnect(): Promise<void> {
		const child = this.process;
		const processClose = this.processClose;
		this.connected = false;
		this.process = undefined;
		this.processClose = undefined;
		this.clearStdinFailureTimer();
		this.failAllPending(
			new Error(`Disconnected from MCP server "${this.registration.name}".`),
		);
		if (!processClose) {
			return;
		}
		if (!child) {
			if (
				!(await settlesWithin(
					processClose,
					STDIO_MCP_FORCED_SHUTDOWN_TIMEOUT_MS,
				))
			) {
				throw new Error(
					`MCP process for "${this.registration.name}" did not close during disconnect.`,
				);
			}
			return;
		}

		// Closing stdin first lets well-behaved MCP servers shut down cleanly. This
		// matters on Windows, where a live child process keeps its cwd locked.
		if (!child.stdin.destroyed) {
			child.stdin.end();
		}
		if (
			await settlesWithin(processClose, STDIO_MCP_GRACEFUL_SHUTDOWN_TIMEOUT_MS)
		) {
			return;
		}

		child.kill();
		if (
			await settlesWithin(processClose, STDIO_MCP_FORCED_SHUTDOWN_TIMEOUT_MS)
		) {
			return;
		}

		child.kill("SIGKILL");
		if (
			!(await settlesWithin(processClose, STDIO_MCP_FORCED_SHUTDOWN_TIMEOUT_MS))
		) {
			throw new Error(
				`MCP process for "${this.registration.name}" did not exit during disconnect.`,
			);
		}
	}

	async listTools(): Promise<readonly McpToolDescriptor[]> {
		const result = (await this.request("tools/list")) as {
			tools?: Array<{
				name?: string;
				description?: string;
				inputSchema?: Record<string, unknown>;
			}>;
		};
		return (result.tools ?? [])
			.filter(
				(
					tool,
				): tool is {
					name: string;
					description?: string;
					inputSchema: Record<string, unknown>;
				} =>
					typeof tool?.name === "string" &&
					typeof tool.inputSchema === "object" &&
					tool.inputSchema !== null,
			)
			.map((tool) => ({
				name: tool.name,
				description: tool.description,
				inputSchema: tool.inputSchema,
			}));
	}

	async callTool(request: {
		name: string;
		arguments?: Record<string, unknown>;
		context?: AgentToolContext;
	}): Promise<McpToolCallResult> {
		const progressToken = `mcp_prog_${this.nextRequestId}_${Date.now()}`;
		const emitUpdate = request.context?.emitUpdate;
		const onProgress = emitUpdate
			? (progress: { progress: number; total?: number; message?: string }) => {
					emitUpdate({ mcpProgress: progress });
				}
			: undefined;
		return this.request(
			"tools/call",
			{
				name: request.name,
				arguments: request.arguments ?? {},
				_meta: { progressToken },
			},
			undefined,
			request.context?.signal,
			progressToken,
			onProgress,
		);
	}

	private spawnProcess(protocolMode: StdioProtocolMode): void {
		const transport = this.registration.transport;
		if (transport.type !== "stdio") {
			throw new Error(
				`Unsupported MCP transport for "${this.registration.name}": ${transport.type}`,
			);
		}

		this.framedParser = new FramedMessageParser();
		this.newlineParser = new NewlineMessageParser();
		this.stderrLines = [];
		this.stdinFailure = undefined;
		this.clearStdinFailureTimer();
		this.protocolMode = protocolMode;

		const childEnv = {
			...process.env,
			...(transport.env ?? {}),
		};
		// No shell: arguments reach the server as literal argv entries. Windows
		// .cmd/.bat launchers go through a narrow, tested cmd.exe command line
		// (see windows-launcher.ts) instead of `shell: true`.
		const plan = planStdioSpawn(transport.command, transport.args ?? [], {
			env: childEnv,
		});
		const platformOptions =
			process.platform === "win32"
				? {
						windowsHide: true,
						...(plan.windowsVerbatimArguments
							? { windowsVerbatimArguments: true }
							: {}),
					}
				: {};
		const child = spawn(plan.file, plan.args, {
			cwd: transport.cwd,
			env: childEnv,
			stdio: ["pipe", "pipe", "pipe"],
			...platformOptions,
		});

		this.process = child;
		this.processClose = new Promise((resolve) => {
			child.once("close", () => resolve());
		});
		child.stdout.on("data", (chunk: Buffer) => this.handleStdout(chunk));
		child.stderr.on("data", (chunk: Buffer) => {
			if (this.process !== child) {
				return;
			}
			this.appendStderr(chunk.toString("utf8"));
		});
		child.once("error", (error) => {
			if (this.process !== child) {
				return;
			}
			this.failAllPending(
				new Error(`MCP process error: ${toErrorMessage(error)}`),
			);
		});
		// A server that dies or closes stdin while a request is still being
		// written fails that write asynchronously on the stdin stream. Without
		// a listener Node raises it as an uncaught exception on the host
		// process. Either way the connection is dead: nothing holds the pipe's
		// read end any more, so no further request can reach the server.
		// A server on its way out gets the graceful window to exit, so the
		// "exit" handler reports its own code and stderr. One still running
		// after that fails the pending requests here and is shut down with the
		// same SIGTERM -> SIGKILL escalation as disconnect().
		child.stdin.on("error", (error) => {
			if (this.process !== child) {
				return;
			}
			this.stdinFailure ??= toErrorMessage(error);
			if (this.stdinFailureTimer !== undefined) {
				return;
			}
			this.stdinFailureTimer = setTimeout(() => {
				this.stdinFailureTimer = undefined;
				if (this.process !== child) {
					return;
				}
				this.failAllPending(
					new Error(
						`MCP server "${this.registration.name}" stopped reading its input before the request was fully delivered (${this.stdinFailure}) and did not exit.`,
					),
				);
				void this.disconnect().catch(() => {});
			}, STDIO_MCP_GRACEFUL_SHUTDOWN_TIMEOUT_MS);
			this.stdinFailureTimer.unref();
		});
		child.once("exit", (code, signal) => {
			if (this.process !== child) {
				return;
			}
			this.connected = false;
			this.process = undefined;
			this.clearStdinFailureTimer();
			const suffix = this.stderrBuffer.trim()
				? ` stderr: ${this.stderrBuffer.trim()}`
				: "";
			this.failAllPending(
				new Error(
					`MCP process exited for "${this.registration.name}" (code=${code ?? "null"}, signal=${signal ?? "null"}).${suffix}${this.describeStdinFailure()}`,
				),
			);
		});
	}

	private appendStderr(text: string): void {
		const incoming = text.split(/\r?\n/);
		if (this.stderrLines.length > 0 && incoming.length > 0) {
			this.stderrLines[this.stderrLines.length - 1] += incoming[0];
			this.stderrLines.push(...incoming.slice(1));
		} else {
			this.stderrLines.push(...incoming);
		}
		if (this.stderrLines.length > StdioMcpClient.MAX_STDERR_LINES) {
			this.stderrLines = this.stderrLines.slice(
				-StdioMcpClient.MAX_STDERR_LINES,
			);
		}
	}

	private handleStdout(chunk: Buffer): void {
		try {
			const messages =
				this.protocolMode === "framed"
					? this.framedParser.push(chunk)
					: this.newlineParser.push(chunk);

			for (const messageText of messages) {
				// Some servers (and the launchers around them, e.g. a Windows
				// `chcp` line from an npm shim) write plain text to stdout next
				// to their JSON-RPC lines. A line that is not a JSON object is
				// noise, not a protocol break: keep it with the stderr text and
				// carry on instead of killing a healthy connection.
				if (this.protocolMode === "newline" && !messageText.trimStart().startsWith("{")) {
					this.appendStderr(`${messageText}\n`);
					continue;
				}
				const message = JSON.parse(messageText) as JsonRpcMessage;
				if (typeof message.id !== "number") {
					const notification = message as { method?: string; params?: unknown };
					if (
						notification.method === "notifications/progress" &&
						notification.params &&
						typeof notification.params === "object"
					) {
						const p = notification.params as {
							progressToken?: string | number;
							progress?: unknown;
							total?: unknown;
							message?: unknown;
						};
						if (
							(typeof p.progressToken === "string" ||
								typeof p.progressToken === "number") &&
							typeof p.progress === "number"
						) {
							const listener = this.progressListeners.get(p.progressToken);
							listener?.({
								progress: p.progress,
								...(typeof p.total === "number" ? { total: p.total } : {}),
								...(typeof p.message === "string" ? { message: p.message } : {}),
							});
						}
					}
					continue;
				}
				const pending = this.takePending(message.id);
				if (!pending) {
					continue;
				}
				if (message.error) {
					const errorMessage =
						message.error.message ||
						`MCP request failed with code ${message.error.code ?? "unknown"}`;
					pending.reject(new Error(errorMessage));
					continue;
				}
				pending.resolve(message.result);
			}
		} catch (error) {
			this.handleProtocolFailure(error);
		}
	}

	private handleProtocolFailure(error: unknown): void {
		const child = this.process;
		if (!child) {
			return;
		}

		this.connected = false;
		this.process = undefined;
		const stderrSuffix = this.stderrBuffer.trim()
			? ` stderr: ${this.stderrBuffer.trim()}`
			: "";
		this.failAllPending(
			new Error(
				`Invalid MCP response from "${this.registration.name}": ${toErrorMessage(error)}.${stderrSuffix}`,
			),
		);
		child.kill();
	}

	private async request(
		method: string,
		params?: Record<string, unknown>,
		timeoutMs = this.requestTimeoutMs,
		signal?: AbortSignal,
		progressToken?: string | number,
		onProgress?: (progress: {
			progress: number;
			total?: number;
			message?: string;
		}) => void,
	): Promise<unknown> {
		const child = this.process;
		if (!child?.stdin.writable) {
			throw new Error(
				`MCP server "${this.registration.name}" is not connected.`,
			);
		}

		const id = this.nextRequestId++;
		const payload: JsonRpcRequest = {
			jsonrpc: "2.0",
			id,
			method,
			...(params ? { params } : {}),
		};

		if (progressToken !== undefined && onProgress) {
			this.progressListeners.set(progressToken, onProgress);
		}
		const resultPromise = new Promise<unknown>((resolve, reject) => {
			const cleanupProgress = () => {
				if (progressToken !== undefined) {
					this.progressListeners.delete(progressToken);
				}
			};
			const timeout = setTimeout(() => {
				cleanupProgress();
				this.takePending(id);
				reject(this.createTimeoutError(method, timeoutMs));
			}, timeoutMs);
			const onAbort = signal
				? () => {
						cleanupProgress();
						const pending = this.takePending(id);
						if (!pending) {
							return;
						}
						// Wave 14: tell the server to stop working on it now, as the
						// protocol says, instead of leaving the operation running.
						try {
							this.notify("notifications/cancelled", {
								requestId: id,
								reason: "The request was stopped.",
							});
						} catch {
							// the server is already gone; nothing is left to cancel
						}
						const error =
							signal.reason instanceof Error
								? signal.reason
								: Object.assign(
										new Error(
											`MCP request aborted for "${this.registration.name}" (${method}).`,
										),
										{ name: "AbortError" },
									);
						pending.reject(error);
					}
				: undefined;
			this.pending.set(id, {
				resolve: (value) => {
					cleanupProgress();
					resolve(value);
				},
				reject: (error) => {
					cleanupProgress();
					reject(error);
				},
				timeout,
				signal,
				onAbort,
			});
			if (signal && onAbort) {
				signal.addEventListener("abort", onAbort, { once: true });
				if (signal.aborted) {
					onAbort();
				}
			}
		});
		if (!this.pending.has(id)) {
			return resultPromise;
		}

		try {
			child.stdin.write(
				this.protocolMode === "framed"
					? encodeFramedMessage(payload)
					: encodeNewlineMessage(payload),
			);
		} catch (error) {
			const pending = this.takePending(id);
			if (pending) {
				pending.reject(
					error instanceof Error ? error : new Error(String(error)),
				);
			}
		}

		return resultPromise;
	}

	private createTimeoutError(method: string, timeoutMs: number): Error {
		return new Error(
			formatMcpTimeoutErrorMessage(this.registration.name, timeoutMs, method) +
				this.describeStdinFailure(),
		);
	}

	private clearStdinFailureTimer(): void {
		if (this.stdinFailureTimer !== undefined) {
			clearTimeout(this.stdinFailureTimer);
			this.stdinFailureTimer = undefined;
		}
	}

	private describeStdinFailure(): string {
		return this.stdinFailure === undefined
			? ""
			: ` The server stopped reading its input before the request was fully delivered (${this.stdinFailure}).`;
	}

	private notify(method: string, params?: Record<string, unknown>): void {
		const child = this.process;
		if (!child?.stdin.writable) {
			return;
		}
		const payload = {
			jsonrpc: "2.0" as const,
			method,
			...(params ? { params } : {}),
		};
		child.stdin.write(
			this.protocolMode === "framed"
				? encodeFramedMessage(payload)
				: encodeNewlineMessage(payload),
		);
	}

	private failAllPending(error: Error): void {
		for (const id of [...this.pending.keys()]) {
			const pending = this.takePending(id);
			if (!pending) {
				continue;
			}
			pending.reject(error);
		}
	}

	private takePending(id: number):
		| {
				resolve: (value: unknown) => void;
				reject: (error: Error) => void;
				timeout: ReturnType<typeof setTimeout>;
				signal?: AbortSignal;
				onAbort?: () => void;
		  }
		| undefined {
		const pending = this.pending.get(id);
		if (!pending) {
			return undefined;
		}
		this.pending.delete(id);
		clearTimeout(pending.timeout);
		if (pending.signal && pending.onAbort) {
			pending.signal.removeEventListener("abort", pending.onAbort);
		}
		return pending;
	}
}

export interface DefaultMcpServerClientFactoryOptions {
	settingsPath?: string;
	clientName?: string;
	clientVersion?: string;
	fetch?: FetchLike;
	/** Keep literal configured headers on the declared MCP origin only. */
	restrictConfiguredHeadersToOrigin?: boolean;
}

export interface ProbeMcpServerConnectionOptions
	extends Omit<DefaultMcpServerClientFactoryOptions, "settingsPath"> {
	serverName: string;
	filePath?: string;
}

export interface ProbeMcpServerConnectionResult {
	serverName: string;
	connected: boolean;
	authorizationRequired: boolean;
	error?: string;
}

class SdkUrlMcpClient implements McpServerClient {
	private client?: Client;
	private authContext?: McpOAuthProviderContext;
	private readonly requestTimeoutMs: number;
	private readonly connectAttemptTimeoutMs: number;

	constructor(
		private readonly registration: McpServerRegistration,
		private readonly options: DefaultMcpServerClientFactoryOptions,
	) {
		this.requestTimeoutMs = resolveMcpRequestTimeoutMs(
			registration.timeoutSeconds,
		);
		// Connect gets its own default budget so an offline server fails fast
		// instead of stalling session.create; an explicit `timeout` overrides
		// it in either direction.
		this.connectAttemptTimeoutMs = isMcpTimeoutConfigured(
			registration.timeoutSeconds,
		)
			? this.requestTimeoutMs
			: DEFAULT_HTTP_MCP_CONNECT_TIMEOUT_MS;
	}

	async connect(): Promise<void> {
		if (this.client) {
			return;
		}
		if (this.registration.transport.type === "stdio") {
			throw new Error(
				`Unsupported MCP transport for "${this.registration.name}": ${this.registration.transport.type}`,
			);
		}

		const authContext = createMcpOAuthProviderContext({
			settingsPath: this.options.settingsPath,
			serverName: this.registration.name,
			redirectUrl:
				this.registration.oauth?.redirectUrl ?? DEFAULT_HTTP_MCP_REDIRECT_URL,
			clientInformation: createMcpOAuthClientInformation(
				this.registration.oauthClient,
			),
		});
		this.authContext = authContext;
		// A normal connection may consume/refresh existing credentials, but it
		// must not initiate a new interactive OAuth flow. Without stored tokens,
		// omit the provider so the MCP SDK reports UnauthorizedError immediately;
		// the host can then render an explicit authorization action.
		const oauthProvider = (await authContext.provider.tokens())
			? authContext.provider
			: undefined;
		let client: Client | undefined;
		try {
			client = new Client({
				name: this.options.clientName?.trim() || "@cline/core",
				version: this.options.clientVersion?.trim() || "0.0.0",
			});
			const transport = createMcpSdkTransport({
				registration: this.registration,
				oauthProvider,
				fetch: this.options.fetch,
				restrictConfiguredHeadersToOrigin:
					this.options.restrictConfiguredHeadersToOrigin,
			});
			await client.connect(transport, {
				timeout: this.connectAttemptTimeoutMs,
			});
			await authContext.clearError();
			this.client = client;
		} catch (error) {
			await client?.close().catch(() => {});
			const effectiveError = augmentMcpTimeoutError(
				error,
				this.registration.name,
				this.connectAttemptTimeoutMs,
			);
			const unauthorized = isMcpUnauthorizedError(error);
			const message = unauthorized
				? this.formatUnauthorizedMessage(authContext.getLastAuthorizationUrl())
				: toErrorMessage(effectiveError);
			if (unauthorized && !this.hasStaticAuthorizationHeader()) {
				await authContext.markAuthorizationRequired(message);
			} else {
				await authContext.markConnectionError(message);
			}
			throw new Error(message);
		}
	}

	async disconnect(): Promise<void> {
		const activeClient = this.client;
		this.client = undefined;
		await activeClient?.close();
	}

	async listTools(): Promise<readonly McpToolDescriptor[]> {
		const client = await this.ensureConnectedClient();
		try {
			const result = await client.listTools(undefined, {
				timeout: this.requestTimeoutMs,
			});
			return result.tools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				inputSchema:
					tool.inputSchema &&
					typeof tool.inputSchema === "object" &&
					!Array.isArray(tool.inputSchema)
						? tool.inputSchema
						: {},
			}));
		} catch (error) {
			return await this.handleOperationError(error);
		}
	}

	async callTool(request: {
		name: string;
		arguments?: Record<string, unknown>;
		context?: AgentToolContext;
	}): Promise<McpToolCallResult> {
		const client = await this.ensureConnectedClient();
		try {
			return await client.callTool(
				{
					name: request.name,
					arguments: request.arguments ?? {},
				},
				undefined,
				{
					timeout: this.requestTimeoutMs,
					signal: request.context?.signal,
					onprogress: request.context?.emitUpdate
						? (p: { progress: number; total?: number; message?: string }) => {
								request.context?.emitUpdate?.({
									mcpProgress: {
										progress: p.progress,
										...(typeof p.total === "number" ? { total: p.total } : {}),
										...(typeof p.message === "string"
											? { message: p.message }
											: {}),
									},
								});
							}
						: undefined,
				},
			);
		} catch (error) {
			return await this.handleOperationError(error);
		}
	}

	private async ensureConnectedClient(): Promise<Client> {
		if (!this.client) {
			await this.connect();
		}
		if (!this.client) {
			throw new Error(
				`MCP server "${this.registration.name}" is not connected.`,
			);
		}
		return this.client;
	}

	private formatUnauthorizedMessage(authUrl: string | undefined): string {
		if (this.hasStaticAuthorizationHeader()) {
			return `MCP server "${this.registration.name}" rejected its configured Authorization header. Update or remove that header before connecting with OAuth.`;
		}
		const base = `MCP server "${this.registration.name}" requires OAuth authorization.`;
		if (!authUrl) {
			return `${base} Run authorizeMcpServerOAuth for this server.`;
		}
		return `${base} Run authorizeMcpServerOAuth for this server and complete this URL: ${authUrl}`;
	}

	private hasStaticAuthorizationHeader(): boolean {
		const transport = this.registration.transport;
		if (transport.type === "stdio") {
			return false;
		}
		return Object.keys(transport.headers ?? {}).some(
			(name) => name.toLowerCase() === "authorization",
		);
	}

	private async handleOperationError(error: unknown): Promise<never> {
		const authContext =
			this.authContext ??
			createMcpOAuthProviderContext({
				settingsPath: this.options.settingsPath,
				serverName: this.registration.name,
				redirectUrl:
					this.registration.oauth?.redirectUrl ?? DEFAULT_HTTP_MCP_REDIRECT_URL,
				clientInformation: createMcpOAuthClientInformation(
					this.registration.oauthClient,
				),
			});
		const effectiveError = augmentMcpTimeoutError(
			error,
			this.registration.name,
			this.requestTimeoutMs,
		);
		const unauthorized = isMcpUnauthorizedError(error);
		const message = unauthorized
			? this.formatUnauthorizedMessage(authContext.getLastAuthorizationUrl())
			: toErrorMessage(effectiveError);
		if (unauthorized && !this.hasStaticAuthorizationHeader()) {
			await authContext.markAuthorizationRequired(message);
		} else {
			await authContext.markConnectionError(message);
		}
		throw new Error(message);
	}
}

export function createDefaultMcpServerClientFactory(
	options: DefaultMcpServerClientFactoryOptions = {},
): McpServerClientFactory {
	return (registration) =>
		registration.transport.type === "stdio"
			? new StdioMcpClient(registration)
			: new SdkUrlMcpClient(registration, options);
}

/**
 * Passively verifies a configured remote MCP endpoint. This may use or refresh
 * existing credentials, but it never starts an interactive OAuth redirect.
 */
export async function probeMcpServerConnection(
	options: ProbeMcpServerConnectionOptions,
): Promise<ProbeMcpServerConnectionResult> {
	const serverName = options.serverName.trim();
	if (!serverName) {
		throw new Error("MCP server name cannot be empty.");
	}
	const { getMcpServerOAuthStatus, resolveMcpServerRegistration } =
		await import("./config-loader");
	const registration = resolveMcpServerRegistration(serverName, {
		filePath: options.filePath,
	});
	if (!registration) {
		throw new Error(`MCP server "${serverName}" is not configured.`);
	}
	if (registration.transport.type === "stdio") {
		throw new Error(
			`MCP server "${serverName}" uses stdio and cannot be passively probed.`,
		);
	}

	const client = await createDefaultMcpServerClientFactory({
		settingsPath: options.filePath,
		clientName: options.clientName,
		clientVersion: options.clientVersion,
		fetch: options.fetch,
	})(registration);
	let connectionError: string | undefined;
	try {
		await client.connect();
	} catch (error) {
		connectionError = toErrorMessage(error);
	} finally {
		await client.disconnect().catch(() => undefined);
	}

	const updatedRegistration = resolveMcpServerRegistration(serverName, {
		filePath: options.filePath,
	});
	const oauthStatus = updatedRegistration
		? getMcpServerOAuthStatus(updatedRegistration)
		: undefined;
	return {
		serverName,
		connected: connectionError === undefined,
		authorizationRequired: oauthStatus?.authorizationRequired === true,
		...(connectionError
			? { error: oauthStatus?.lastError ?? connectionError }
			: {}),
	};
}
