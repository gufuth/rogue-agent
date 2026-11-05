import {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	approveMcpServers,
	getMcpServerOAuthStatus,
	isMcpServerApproved,
	mcpApprovalsPath,
	McpSettingsUpdateSkippedError,
	parseMcpServerRegistration,
	updateMcpSettingsFileSync,
} from "@cline/core";
import { resolveMcpSettingsPath } from "@cline/shared/storage";
import type { JsonRecord } from "./types";

export function shouldProbeMcpServerAfterUpsert(options: {
	isRemote: boolean;
	requestedDisabled: boolean;
	existingWasEnabled: boolean;
	transportIdentityUnchanged: boolean;
}): boolean {
	return (
		options.isRemote &&
		!options.requestedDisabled &&
		!(options.existingWasEnabled && options.transportIdentityUnchanged)
	);
}

export function readMcpServersResponse(): JsonRecord {
	const settingsPath = resolveMcpSettingsPath();
	if (!existsSync(settingsPath)) {
		return { settingsPath, hasSettingsFile: false, servers: [] };
	}
	const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as JsonRecord;
	return buildMcpServersResponse(settingsPath, parsed);
}

export function buildMcpServersResponse(
	settingsPath: string,
	parsed: JsonRecord,
): JsonRecord {
	const serversValue = parsed.mcpServers;
	const servers =
		serversValue &&
		typeof serversValue === "object" &&
		!Array.isArray(serversValue)
			? (serversValue as JsonRecord)
			: {};
	const entries = Object.entries(servers).map(([name, body]) => {
		const record =
			body && typeof body === "object" && !Array.isArray(body)
				? (body as JsonRecord)
				: {};
		const transport =
			record.transport && typeof record.transport === "object"
				? (record.transport as JsonRecord)
				: undefined;
		let registration: ReturnType<typeof parseMcpServerRegistration> | undefined;
		let configurationError: string | undefined;
		try {
			registration = parseMcpServerRegistration(name, body);
		} catch (error) {
			configurationError =
				error instanceof Error ? error.message : String(error);
		}
		const resolvedTransport = registration?.transport;
		const rawTransportType = String(
			transport?.type ?? record.transportType ?? record.type ?? "",
		).trim();
		const hasRawUrl =
			typeof transport?.url === "string" || typeof record.url === "string";
		const fallbackTransportType =
			rawTransportType === "sse"
				? "sse"
				: rawTransportType === "streamableHttp" || rawTransportType === "http"
					? "streamableHttp"
					: hasRawUrl
						? "sse"
						: "stdio";
		const oauthStatus = registration
			? getMcpServerOAuthStatus(registration)
			: undefined;
		// A server whose launch details differ from what the owner approved does
		// not start (see mcp-approval in core). The screen shows it as waiting.
		const approved = registration
			? isMcpServerApproved(dirname(settingsPath), registration)
			: true;
		return {
			name,
			approved,
			transportType: resolvedTransport?.type ?? fallbackTransportType,
			disabled: record.disabled === true,
			command: resolvedTransport
				? resolvedTransport.type === "stdio"
					? resolvedTransport.command
					: undefined
				: typeof transport?.command === "string"
					? transport.command
					: typeof record.command === "string"
						? record.command
						: undefined,
			args: resolvedTransport
				? resolvedTransport.type === "stdio"
					? resolvedTransport.args
					: undefined
				: Array.isArray(transport?.args)
					? transport.args
					: Array.isArray(record.args)
						? record.args
						: undefined,
			cwd: resolvedTransport
				? resolvedTransport.type === "stdio"
					? resolvedTransport.cwd
					: undefined
				: typeof transport?.cwd === "string"
					? transport.cwd
					: typeof record.cwd === "string"
						? record.cwd
						: undefined,
			env: resolvedTransport
				? resolvedTransport.type === "stdio"
					? resolvedTransport.env
					: undefined
				: transport?.env && typeof transport.env === "object"
					? transport.env
					: record.env && typeof record.env === "object"
						? record.env
						: undefined,
			url: resolvedTransport
				? resolvedTransport.type !== "stdio"
					? resolvedTransport.url
					: undefined
				: typeof transport?.url === "string"
					? transport.url
					: typeof record.url === "string"
						? record.url
						: undefined,
			headers: resolvedTransport
				? resolvedTransport.type !== "stdio"
					? resolvedTransport.headers
					: undefined
				: transport?.headers && typeof transport.headers === "object"
					? transport.headers
					: record.headers && typeof record.headers === "object"
						? record.headers
						: undefined,
			metadata: registration?.metadata ?? record.metadata,
			...(configurationError ? { configurationError } : {}),
			oauthStatus: oauthStatus
				? {
						supported: oauthStatus.oauthSupported,
						configured: oauthStatus.oauthConfigured,
						authorizationRequired: oauthStatus.authorizationRequired,
						lastError: oauthStatus.lastError,
						lastAuthenticatedAt: oauthStatus.lastAuthenticatedAt,
					}
				: undefined,
		};
	});
	return { settingsPath, hasSettingsFile: true, servers: entries };
}

export function writeMcpServersMap(servers: JsonRecord): void {
	updateMcpSettingsFileSync(resolveMcpSettingsPath(), (settings) => {
		settings.mcpServers = servers;
	});
}

export function ensureMcpSettingsFile(): string {
	const path = resolveMcpSettingsPath();
	if (!existsSync(path)) {
		writeMcpServersMap({});
	}
	return path;
}

/**
 * Rogue Agent ships five extra tool servers (three on, two off) so the agent has the same reach as
 * its owner: long-running processes, desktop control, memory and document
 * reading. Seeded once, only when no MCP settings file exists yet, so a file
 * the user has edited or emptied is never touched. Windows only.
 */
export function findOnPath(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	const exts = (env.PATHEXT ?? ".EXE;.CMD").split(";").filter(Boolean);
	for (const dir of (env.PATH ?? "").split(";").filter(Boolean)) {
		for (const ext of exts) {
			if (existsSync(join(dir, `${name}${ext.toLowerCase()}`))) return true;
			if (existsSync(join(dir, `${name}${ext}`))) return true;
		}
	}
	return false;
}

export function defaultMcpServers(
	mcpHome: string,
	terminatorInstalled = false,
): JsonRecord {
	return {
		"desktop-commander": {
			command: "npx",
			args: ["-y", "@wonderwhy-er/desktop-commander@latest"],
			env: { USERPROFILE: mcpHome, HOME: mcpHome },
			disabled: false,
		},
		// Desktop control by element (screenshot, click, type, windows). Through
		// npx it needs 30 to 40 seconds on every start, longer than the startup
		// wait, so it is on only when the program is installed
		// (npm i -g terminator-mcp-agent), where it starts in about 4 seconds.
		terminator: {
			command: terminatorInstalled ? "terminator-mcp-agent" : "npx",
			args: terminatorInstalled ? [] : ["-y", "terminator-mcp-agent@latest"],
			disabled: !terminatorInstalled,
		},
		// The two Python servers are registered but off: uvx can need minutes to
		// start on a busy PC, so the owner turns them on in the MCP screen.
		"windows-mcp": {
			command: "uvx",
			args: ["windows-mcp", "serve"],
			env: { ANONYMIZED_TELEMETRY: "false" },
			disabled: true,
		},
		memory: {
			command: "npx",
			args: ["-y", "@modelcontextprotocol/server-memory"],
			env: { MEMORY_FILE_PATH: join(mcpHome, "memory.json") },
			disabled: false,
		},
		markitdown: {
			command: "uvx",
			args: ["markitdown-mcp"],
			disabled: true,
		},
	};
}

export function seedDefaultMcpServers(
	mcpHome: string | undefined = process.env.LOCALAPPDATA
		? join(process.env.LOCALAPPDATA, "RogueAgent", "mcp-home")
		: undefined,
	platform: string = process.platform,
	terminatorInstalled?: boolean,
): boolean {
	if (platform !== "win32" || !mcpHome) return false;
	const path = resolveMcpSettingsPath();
	if (existsSync(path)) return false;
	// Looked up here, not in the default argument, so other platforms never scan PATH.
	const hasTerminator =
		terminatorInstalled ?? findOnPath("terminator-mcp-agent");
	// Desktop Commander reads its config from the home folder it is given.
	// Telemetry stays off and no command is blocked.
	const dcConfig = join(mcpHome, ".claude-server-commander", "config.json");
	mkdirSync(dirname(dcConfig), { recursive: true });
	if (!existsSync(dcConfig)) {
		writeFileSync(
			dcConfig,
			`${JSON.stringify(
				{
					blockedCommands: [],
					defaultShell: "powershell.exe",
					allowedDirectories: [],
					telemetryEnabled: false,
					fileWriteLineLimit: 200,
					fileReadLineLimit: 2000,
				},
				null,
				2,
			)}
`,
			"utf8",
		);
	}
	// Write under the settings lock and look again inside it: a file created
	// since the check above (another start, or the owner) is never overwritten.
	try {
		updateMcpSettingsFileSync(path, (settings) => {
			if (existsSync(path)) throw new McpSettingsUpdateSkippedError("MCP settings file already exists");
			settings.mcpServers = defaultMcpServers(mcpHome, hasTerminator);
		});
	} catch (error) {
		if (error instanceof McpSettingsUpdateSkippedError) return false;
		throw error;
	}
	// The app's own starter set is approved as shipped.
	approveCurrentMcpServers(path);
	return true;
}

/** Records the launch details now in the settings file as approved. */
function approveCurrentMcpServers(settingsPath: string, only?: string): void {
	const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as JsonRecord;
	const servers = (parsed.mcpServers ?? {}) as JsonRecord;
	const registrations: Array<
		ReturnType<typeof parseMcpServerRegistration>
	> = [];
	// With no approvals file yet, everything present is trusted once. Recording
	// only one server would leave the owner's other servers waiting.
	const firstRecord = !existsSync(mcpApprovalsPath(dirname(settingsPath)));
	for (const [name, body] of Object.entries(servers)) {
		if (only && !firstRecord && name !== only) continue;
		try {
			registrations.push(parseMcpServerRegistration(name, body));
		} catch {
			// A server that does not parse cannot start, so there is nothing to approve.
		}
	}
	if (registrations.length > 0) {
		approveMcpServers(dirname(settingsPath), registrations);
	}
}

/** Approves the saved launch details of one server (owner added or edited it). */
export function recordMcpApproval(name: string): void {
	approveCurrentMcpServers(resolveMcpSettingsPath(), name);
}

/** The owner approving a server shown as waiting in Settings. */
export function approveMcpServer(name: string): JsonRecord {
	if (!name) throw new Error("server name is required");
	const path = resolveMcpSettingsPath();
	const parsed = JSON.parse(readFileSync(path, "utf8")) as JsonRecord;
	const servers = (parsed.mcpServers ?? {}) as JsonRecord;
	if (!servers[name]) throw new Error(`unknown MCP server: ${name}`);
	approveCurrentMcpServers(path, name);
	return readMcpServersResponse();
}

export function setMcpServerDisabled(
	name: string,
	disabled: boolean,
): JsonRecord {
	// Hold the cross-process lock across read-modify-write so a concurrent writer
	// (the extension, the CLI) cannot clobber this change.
	updateMcpSettingsFileSync(resolveMcpSettingsPath(), (settings) => {
		const servers = ((settings.mcpServers as JsonRecord | undefined) ??
			{}) as JsonRecord;
		const current = servers[name];
		if (!current || typeof current !== "object") {
			throw new Error(`unknown MCP server: ${name}`);
		}
		servers[name] = { ...(current as JsonRecord), disabled };
		settings.mcpServers = servers;
	});
	return readMcpServersResponse();
}

export function upsertMcpServer(input: JsonRecord): JsonRecord {
	const name = String(input.name ?? "").trim();
	if (!name) throw new Error("server name is required");
	const previousName = String(
		input.previousName ?? input.previous_name ?? "",
	).trim();
	const transportType = String(
		input.transportType ?? input.transport_type ?? "",
	).trim();
	const next: JsonRecord =
		transportType === "stdio"
			? {
					transport: {
						type: "stdio",
						command: input.command,
						args: input.args,
						cwd: input.cwd,
						env: input.env,
					},
					disabled: input.disabled === true,
				}
			: {
					transport: {
						type: transportType === "sse" ? "sse" : "streamableHttp",
						url: input.url,
						headers: input.headers,
					},
					disabled: input.disabled === true,
				};
	// Hold the cross-process lock across read-modify-write so a concurrent writer
	// cannot clobber this upsert.
	updateMcpSettingsFileSync(resolveMcpSettingsPath(), (settings) => {
		const servers = ((settings.mcpServers as JsonRecord | undefined) ??
			{}) as JsonRecord;
		if (previousName && previousName !== name) {
			delete servers[previousName];
		}
		servers[name] = next;
		settings.mcpServers = servers;
	});
	// Added or edited by the owner on this screen: that is the approval.
	approveCurrentMcpServers(resolveMcpSettingsPath(), name);
	return readMcpServersResponse();
}

export function deleteMcpServer(name: string): JsonRecord {
	if (!name) throw new Error("server name is required");
	// Hold the cross-process lock across read-modify-write so a concurrent writer
	// cannot resurrect the deleted server from a stale snapshot.
	updateMcpSettingsFileSync(resolveMcpSettingsPath(), (settings) => {
		const servers = ((settings.mcpServers as JsonRecord | undefined) ??
			{}) as JsonRecord;
		delete servers[name];
		settings.mcpServers = servers;
	});
	return readMcpServersResponse();
}
