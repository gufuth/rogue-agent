import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join, normalize } from "node:path";
import process from "node:process";
import { listActiveConnectors } from "@cline/core";
import {
	buildConnectorConnectArgs,
	CONNECTOR_PLATFORMS,
	listConnectorCatalog,
	setConnectorCliLaunchSpec,
	withResolvedClineBuildEnv,
} from "@cline/shared";
import { resolveDesktopCliPath } from "./cli-runtime";
import type { JsonRecord } from "./types";

type ConnectorField = {
	flag: string;
	label: string;
	placeholder?: string;
	required?: boolean;
	help?: string[];
	initialValue?: string;
	options?: Array<{ value: string; label: string; hint?: string }>;
	includeWhen?: {
		flag: string;
		equals?: string;
		notEquals?: string;
	};
};

type ConnectorSecurityField = {
	key: string;
	label: string;
	placeholder?: string;
	help?: string[];
	requiredMessage: string;
};

type WebviewConnectorChannel = {
	id: string;
	name: string;
	type: "polling" | "webhook" | "hybrid";
	hint: string;
	fields: ConnectorField[];
	security?: {
		prompt: string;
		fields: ConnectorSecurityField[];
	};
};

type WebviewConnectorChannelsResponse = {
	available: WebviewConnectorChannel[];
	active: ReturnType<typeof listActiveConnectors>;
};

type CliConnectCommand = {
	launcher: string;
	childArgs: string[];
};

const ANSI_ESCAPE_PATTERN = new RegExp(
	[
		"[\\u001B\\u009B][[\\]()#;?]*",
		"(?:(?:(?:[a-zA-Z\\d]*(?:;[a-zA-Z\\d]*)*)?\\u0007)",
		"|(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]))",
	].join(""),
	"g",
);

function asRecord(value: unknown): JsonRecord | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: undefined;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value.trim() || undefined : undefined;
}

function asStringRecord(value: unknown): Record<string, string> {
	const record = asRecord(value);
	if (!record) return {};
	return Object.fromEntries(
		Object.entries(record).filter(
			(entry): entry is [string, string] => typeof entry[1] === "string",
		),
	);
}

function stripAnsi(value: string): string {
	return value.replace(ANSI_ESCAPE_PATTERN, "");
}

function normalizeConnectorError(rawMessage: string, fallback: string): string {
	const message =
		stripAnsi(rawMessage)
			.replace(/\r\n/g, "\n")
			.trim()
			.replace(/^(?:error:\s*)+/i, "")
			.trim() || fallback;

	if (
		/^Telegram getMe failed \(401 Unauthorized\): Unauthorized$/i.test(message)
	) {
		return "Telegram rejected this bot token. Copy the token from @BotFather and try again.";
	}

	return message.slice(0, 2_000);
}

function buildCliConnectCommand(
	workspaceRoot: string,
	args: string[],
	options: {
		execPath?: string;
		cliPath?: string;
		desktopCliPath?: string;
		exists?: (path: string) => boolean;
	} = {},
): CliConnectCommand {
	const desktopCliPath = options.desktopCliPath ?? resolveDesktopCliPath();
	if (desktopCliPath) {
		return { launcher: desktopCliPath, childArgs: ["connect", ...args] };
	}
	const execPath = options.execPath ?? process.execPath;
	const cliPath =
		options.cliPath ?? normalize(join(workspaceRoot, "apps/cli/src/index.ts"));
	const exists = options.exists ?? existsSync;
	const runtimeName = basename(execPath).toLowerCase();
	const isBunRuntime = runtimeName.includes("bun");
	const isNodeRuntime = runtimeName === "node" || runtimeName === "node.exe";
	const useBunSourceEntrypoint =
		(isBunRuntime || isNodeRuntime) && exists(cliPath);
	const launcher = isBunRuntime
		? execPath
		: useBunSourceEntrypoint
			? "bun"
			: execPath;
	const childArgs = useBunSourceEntrypoint
		? ["--conditions=development", cliPath, "connect", ...args]
		: ["connect", ...args];
	return { launcher, childArgs };
}

export function configureConnectorCliLaunch(workspaceRoot: string): void {
	const command = buildCliConnectCommand(workspaceRoot, []);
	setConnectorCliLaunchSpec({
		launcher: command.launcher,
		connectArgsPrefix: command.childArgs,
		cwd: workspaceRoot,
	});
}

export function connectorChannelsPayload(): WebviewConnectorChannelsResponse {
	const supported = new Set(
		listConnectorCatalog().map((connector) => connector.name),
	);
	const available: WebviewConnectorChannel[] = CONNECTOR_PLATFORMS.filter(
		(platform) => supported.has(platform.id),
	).map((platform) => ({
		id: platform.id,
		name: platform.name,
		type: platform.type,
		hint: platform.hint,
		fields: platform.fields.map((field) => ({
			flag: field.flag,
			label: field.label,
			placeholder: field.placeholder,
			required: field.required,
			help: field.help,
			initialValue: field.initialValue,
			options: field.options,
			includeWhen: field.includeWhen,
		})),
		security: platform.security
			? {
					prompt: platform.security.prompt,
					fields: platform.security.fields.map((field) => ({
						key: field.key,
						label: field.label,
						placeholder: field.placeholder,
						help: field.help,
						requiredMessage: field.requiredMessage,
					})),
				}
			: undefined,
	}));
	return { available, active: listActiveConnectors() };
}

/** Wave 14: a connect or stop command gets this long, and this much output. */
const CONNECT_COMMAND_TIMEOUT_MS = 120_000;
const CONNECT_COMMAND_MAX_BYTES = 1_000_000;

function killProcessTree(pid: number | undefined): void {
	if (!pid) return;
	try {
		if (process.platform === "win32") {
			// /T takes everything the command started with it.
			spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			}).on("error", () => undefined);
		} else {
			process.kill(pid, "SIGKILL");
		}
	} catch {
		// already gone
	}
}

export async function runBoundedProcess(
	launcher: string,
	childArgs: string[],
	options: {
		cwd: string;
		env: NodeJS.ProcessEnv;
		timeoutMs?: number;
		maxBytes?: number;
	},
): Promise<{
	code: number;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	truncated: boolean;
}> {
	const maxBytes = options.maxBytes ?? CONNECT_COMMAND_MAX_BYTES;
	const child = spawn(launcher, childArgs, {
		cwd: options.cwd,
		env: options.env,
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	let stdout = "";
	let stderr = "";
	let timedOut = false;
	let truncated = false;
	const keep = (current: string, chunk: unknown): string => {
		if (current.length >= maxBytes) {
			truncated = true;
			return current;
		}
		const next = current + String(chunk);
		if (next.length > maxBytes) {
			truncated = true;
			return next.slice(0, maxBytes);
		}
		return next;
	};
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk) => {
		stdout = keep(stdout, chunk);
	});
	child.stderr?.on("data", (chunk) => {
		stderr = keep(stderr, chunk);
	});
	const timer = setTimeout(() => {
		timedOut = true;
		killProcessTree(child.pid);
	}, options.timeoutMs ?? CONNECT_COMMAND_TIMEOUT_MS);
	try {
		const code = await new Promise<number>((resolve, reject) => {
			child.on("error", reject);
			child.on("close", (exitCode) => resolve(exitCode ?? (timedOut ? 1 : 0)));
		});
		return { code: timedOut && code === 0 ? 1 : code, stdout, stderr, timedOut, truncated };
	} finally {
		clearTimeout(timer);
	}
}

async function runCliConnectCommand(
	workspaceRoot: string,
	args: string[],
): Promise<{
	code: number;
	stdout: string;
	stderr: string;
}> {
	const { launcher, childArgs } = buildCliConnectCommand(workspaceRoot, args);
	const result = await runBoundedProcess(launcher, childArgs, {
		cwd: workspaceRoot,
		env: withResolvedClineBuildEnv(process.env),
	});
	if (result.timedOut) {
		return {
			code: result.code || 1,
			stdout: result.stdout,
			stderr: `${result.stderr}
The connector command took too long and was stopped.`.trim(),
		};
	}
	return { code: result.code, stdout: result.stdout, stderr: result.stderr };
}

async function waitForConnectorState(
	predicate: () => boolean,
	timeoutMs = 5_000,
): Promise<void> {
	const startedAt = Date.now();
	while (Date.now() - startedAt < timeoutMs) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(
		`connector did not reach expected state within ${timeoutMs}ms`,
	);
}

function buildConnectorStartArgs(args?: Record<string, unknown>): string[] {
	const channel = asString(args?.channel);
	if (!channel) throw new Error("channel is required");
	const platform = CONNECTOR_PLATFORMS.find((entry) => entry.id === channel);
	if (!platform) throw new Error(`unknown connector channel: ${channel}`);
	const supported = new Set(
		listConnectorCatalog().map((connector) => connector.name),
	);
	if (!supported.has(platform.id)) {
		throw new Error(`connector channel is not available: ${channel}`);
	}
	const security = asRecord(args?.security);
	return [
		channel,
		...buildConnectorConnectArgs(
			platform,
			asStringRecord(args?.values),
			security
				? {
						enabled: security.enabled === true,
						values: asStringRecord(security.values),
					}
				: undefined,
		),
	];
}

function buildConnectorLaunchArgs(
	cliArgs: string[],
	isRestart: boolean,
): string[] {
	return isRestart ? ["--restart", ...cliArgs] : cliArgs;
}

function shouldRestartConnector(channel: string, activeCount: number): boolean {
	if (activeCount > 1) {
		throw new Error(
			`cannot safely restart ${channel}: ${activeCount} instances are active; stop the intended instances explicitly first`,
		);
	}
	return activeCount === 1;
}

export async function startConnectorChannel(
	workspaceRoot: string,
	args?: Record<string, unknown>,
): Promise<WebviewConnectorChannelsResponse> {
	const cliArgs = buildConnectorStartArgs(args);
	const channel = cliArgs[0] ?? "";
	const activeCount = listActiveConnectors().filter(
		(connector) => connector.type === channel,
	).length;
	const isRestart = shouldRestartConnector(channel, activeCount);
	const result = await runCliConnectCommand(
		workspaceRoot,
		buildConnectorLaunchArgs(cliArgs, isRestart),
	);
	if (result.code !== 0) {
		throw new Error(
			normalizeConnectorError(
				result.stderr || result.stdout,
				"connector start failed",
			),
		);
	}
	await waitForConnectorState(() =>
		listActiveConnectors().some((connector) => connector.type === channel),
	);
	return connectorChannelsPayload();
}

export const __test__ = {
	buildCliConnectCommand,
	buildConnectorLaunchArgs,
	shouldRestartConnector,
};

export async function stopConnectorChannel(
	workspaceRoot: string,
	args?: Record<string, unknown>,
): Promise<WebviewConnectorChannelsResponse> {
	const channel = asString(args?.channel);
	if (!channel) throw new Error("channel is required");
	const supported = new Set(
		listConnectorCatalog().map((connector) => connector.name),
	);
	if (!supported.has(channel)) {
		throw new Error(`unknown connector channel: ${channel}`);
	}
	const result = await runCliConnectCommand(workspaceRoot, ["--stop", channel]);
	if (result.code !== 0) {
		throw new Error(
			normalizeConnectorError(
				result.stderr || result.stdout,
				"connector stop failed",
			),
		);
	}
	await waitForConnectorState(
		() =>
			!listActiveConnectors().some((connector) => connector.type === channel),
	);
	return connectorChannelsPayload();
}
