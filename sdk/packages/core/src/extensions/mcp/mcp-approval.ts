/**
 * MCP server approval.
 *
 * A tool server in the settings file is a program the app launches. A server
 * only starts when its exact launch details (command, arguments, folder,
 * environment, address, headers) match what the owner approved. A new server,
 * or an existing one whose details changed, waits for approval and does not
 * start.
 *
 * Approvals live in `cline_mcp_approved.json` next to the settings file. When
 * that file does not exist yet, every server already present is approved once
 * (an install from before this check keeps working). The app's own settings
 * screen approves what the owner adds or edits through it.
 *
 * This guards against accidental and agent-made edits to the settings file. It
 * is not a defence against a process that can already write both files.
 */

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { McpServerRegistration } from "./types";

export const MCP_APPROVALS_FILE = "cline_mcp_approved.json";

type ApprovalMap = Record<string, string>;

function stable(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stable);
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value as Record<string, unknown>).sort()) {
			const item = (value as Record<string, unknown>)[key];
			if (item !== undefined) out[key] = stable(item);
		}
		return out;
	}
	return value;
}

/** Hash of the launch details. `disabled` and timeouts are deliberately left out. */
export function fingerprintMcpTransport(transport: unknown): string {
	return createHash("sha256")
		.update(JSON.stringify(stable(transport ?? null)))
		.digest("hex");
}

export function mcpApprovalsPath(settingsDir: string): string {
	return join(settingsDir, MCP_APPROVALS_FILE);
}

function readApprovals(settingsDir: string): ApprovalMap | undefined {
	const path = mcpApprovalsPath(settingsDir);
	if (!existsSync(path)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as {
			servers?: unknown;
		};
		const servers = parsed.servers;
		if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
			return {};
		}
		const out: ApprovalMap = {};
		for (const [name, value] of Object.entries(servers)) {
			if (typeof value === "string") out[name] = value;
		}
		return out;
	} catch {
		// Unreadable means nothing is approved, never "approve everything".
		return {};
	}
}

function writeApprovals(settingsDir: string, servers: ApprovalMap): void {
	const path = mcpApprovalsPath(settingsDir);
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ servers }, null, "\t")}\n`, "utf8");
	renameSync(temp, path);
}

/** Records the current launch details of these servers as approved. */
export function approveMcpServers(
	settingsDir: string,
	registrations: ReadonlyArray<Pick<McpServerRegistration, "name" | "transport">>,
): void {
	const approvals = readApprovals(settingsDir) ?? {};
	for (const registration of registrations) {
		approvals[registration.name] = fingerprintMcpTransport(
			registration.transport,
		);
	}
	writeApprovals(settingsDir, approvals);
}

export function isMcpServerApproved(
	settingsDir: string,
	registration: Pick<McpServerRegistration, "name" | "transport">,
): boolean {
	const approvals = readApprovals(settingsDir);
	if (!approvals) return true;
	return (
		approvals[registration.name] ===
		fingerprintMcpTransport(registration.transport)
	);
}

export interface McpApprovalSplit<T extends Pick<McpServerRegistration, "name" | "transport">> {
	approved: T[];
	pending: T[];
}

/**
 * Splits servers into approved and pending. With no approvals file yet, the
 * servers present now are approved once and the file is created.
 */
export function splitMcpServersByApproval<
	T extends Pick<McpServerRegistration, "name" | "transport">,
>(settingsDir: string, registrations: readonly T[]): McpApprovalSplit<T> {
	let approvals = readApprovals(settingsDir);
	if (!approvals) {
		try {
			approveMcpServers(settingsDir, registrations);
			approvals = readApprovals(settingsDir) ?? {};
		} catch {
			// Cannot record approvals: fail closed for this run.
			approvals = {};
		}
	}
	const approved: T[] = [];
	const pending: T[] = [];
	for (const registration of registrations) {
		const match =
			approvals[registration.name] ===
			fingerprintMcpTransport(registration.transport);
		(match ? approved : pending).push(registration);
	}
	return { approved, pending };
}
