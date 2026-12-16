import {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import {
	approveMcpServers,
	getMcpServerOAuthStatus,
	isMcpServerApproved,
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
			...(record.disabled === true && disabledReasonOf(record)
				? { disabledReason: disabledReasonOf(record) }
				: {}),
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

function disabledReasonOf(record: JsonRecord): string | undefined {
	const metadata = record.metadata;
	if (metadata && typeof metadata === "object") {
		const reason = (metadata as JsonRecord).disabledReason;
		if (typeof reason === "string" && reason.trim()) return reason.trim();
	}
	return undefined;
}

export function ensureMcpSettingsFile(): string {
	const path = resolveMcpSettingsPath();
	if (!existsSync(path)) {
		writeMcpServersMap({});
	}
	return path;
}

/**
 * Rogue Agent registers five extra tool servers so the owner can toggle them on
 * when needed (Windows GUI control, long-running processes, graph memory, and
 * document reading). Only an already-installed approved Terminator starts
 * enabled; the rest start registered-off because Rogue Agent already has
 * native shell, file, and memory tools and extra MCP schemas bloat every prompt.
 * Seeded once, only when no MCP settings file exists yet, so a file the user
 * has edited or emptied is never touched. Windows only.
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

/** Node itself and its npx launcher must both be found (wave 13). */
export function nodeAndNpxFound(env: NodeJS.ProcessEnv = process.env): boolean {
	return findOnPath("node", env) && findOnPath("npx", env);
}

/**
 * Exact versions the starter servers run (wave 11: no @latest, no floating
 * package). Change them here, on purpose, when a new version has been tried.
 */
export const PINNED_MCP_PACKAGES = {
	desktopCommander: "@wonderwhy-er/desktop-commander@0.3.2",
	terminator: "terminator-mcp-agent@0.24.28",
	memory: "@modelcontextprotocol/server-memory@2.1.1",
	// Wave 14: the two Python servers are pinned too (uvx "name==version").
	windowsMcp: "windows-mcp==0.8.8",
	markitdown: "markitdown-mcp==0.0.1a8",
} as const;

/** The only Terminator version the starter set is allowed to switch on. */
export const PINNED_TERMINATOR_VERSION = "0.24.28";

export const TERMINATOR_VERSION_REASON = "installed Terminator is not the approved version";

/**
 * Asks the installed Terminator program for its version. Returns undefined
 * when it cannot be read, which counts as "not the approved version".
 */
export function probeTerminatorVersion(): string | undefined {
	try {
		const out = execFileSync("terminator-mcp-agent", ["--version"], {
			encoding: "utf8",
			timeout: 5000,
			windowsHide: true,
			stdio: ["ignore", "pipe", "ignore"],
		});
		return /\d+\.\d+\.\d+/.exec(out)?.[0];
	} catch {
		return undefined;
	}
}

export const NEEDS_NODE_REASON = "needs Node";

export function defaultMcpServers(
	mcpHome: string,
	installedTerminator = false,
	nodeFound = true,
	// Left out, an installed Terminator counts as the approved version (older
	// callers). The first-run seed always passes the version it really read.
	terminatorVersion: string | undefined = installedTerminator
		? PINNED_TERMINATOR_VERSION
		: undefined,
): JsonRecord {
	// Wave 14: an installed Terminator is switched on only at the pinned version.
	const terminatorInstalled =
		installedTerminator && terminatorVersion === PINNED_TERMINATOR_VERSION;
	const terminatorWrongVersion = installedTerminator && !terminatorInstalled;
	// A server that runs through npx is switched on only when Node is found.
	// Otherwise it is saved switched off with a plain reason, so chat still works.
	const npxOff = nodeFound
		? {}
		: { metadata: { disabledReason: NEEDS_NODE_REASON } };
	return {
		"desktop-commander": {
			command: "npx",
			args: ["-y", PINNED_MCP_PACKAGES.desktopCommander],
			env: { USERPROFILE: mcpHome, HOME: mcpHome },
			disabled: true,
			...npxOff,
		},
		// Desktop control by element (screenshot, click, type, windows). Through
		// npx it needs 30 to 40 seconds on every start, longer than the startup
		// wait, so it is on only when the program is installed
		// (npm i -g terminator-mcp-agent), where it starts in about 4 seconds.
		terminator: {
			command: terminatorInstalled ? "terminator-mcp-agent" : "npx",
			args: terminatorInstalled
				? []
				: ["-y", PINNED_MCP_PACKAGES.terminator],
			disabled: !terminatorInstalled,
			...(terminatorWrongVersion
				? { metadata: { disabledReason: TERMINATOR_VERSION_REASON } }
				: !terminatorInstalled && !nodeFound
					? { metadata: { disabledReason: NEEDS_NODE_REASON } }
					: {}),
		},
		// The two Python servers are registered but off: uvx can need minutes to
		// start on a busy PC, so the owner turns them on in the MCP screen.
		"windows-mcp": {
			command: "uvx",
			args: [PINNED_MCP_PACKAGES.windowsMcp, "serve"],
			env: { ANONYMIZED_TELEMETRY: "false" },
			disabled: true,
		},
		memory: {
			command: "npx",
			args: ["-y", PINNED_MCP_PACKAGES.memory],
			env: { MEMORY_FILE_PATH: join(mcpHome, "memory.json") },
			disabled: true,
			...npxOff,
		},
		markitdown: {
			command: "uvx",
			args: [PINNED_MCP_PACKAGES.markitdown],
			disabled: true,
		},
	};
}

export function resolveDefaultMcpHome(
	env: Partial<NodeJS.ProcessEnv> = process.env,
): string | undefined {
	const rogueHome = env.ROGUE_AGENT_HOME?.trim();
	if (rogueHome) return join(rogueHome, "mcp-home");
	const localAppData = env.LOCALAPPDATA?.trim();
	if (localAppData) return join(localAppData, "RogueAgent", "mcp-home");
	return undefined;
}

export function seedDefaultMcpServers(
	mcpHome: string | undefined = resolveDefaultMcpHome(),
	platform: string = process.platform,
	terminatorInstalled?: boolean,
	nodeFound?: boolean,
	terminatorVersion?: string,
): boolean {
	if (platform !== "win32" || !mcpHome) return false;
	const path = resolveMcpSettingsPath();
	if (existsSync(path)) return false;
	// Looked up here, not in the default argument, so other platforms never scan PATH.
	const hasTerminator =
		terminatorInstalled ?? findOnPath("terminator-mcp-agent");
	const hasNode = nodeFound ?? nodeAndNpxFound();
	// Wave 14: when the caller did not say, ask the installed program itself.
	const termVersion =
		terminatorVersion ??
		(terminatorInstalled === undefined && hasTerminator
			? probeTerminatorVersion()
			: terminatorInstalled
				? PINNED_TERMINATOR_VERSION
				: undefined);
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
			settings.mcpServers = defaultMcpServers(
				mcpHome,
				hasTerminator,
				hasNode,
				termVersion,
			);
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
	// Wave 16 (A1): `only` is always honoured, even before an approvals file
	// exists. The shipped starter set is approved as a whole by the explicit
	// call in seedDefaultMcpServers (no `only`), never as a side effect here.
	for (const [name, body] of Object.entries(servers)) {
		if (only && name !== only) continue;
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
