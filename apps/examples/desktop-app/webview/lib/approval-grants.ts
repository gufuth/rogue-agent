import { commandsFrom, words } from "@/lib/approval-touch-line";

/**
 * "Just this time / For this chat / Always" on an approval card.
 *
 * A grant lets the card approve itself next time, but only for a kind of step
 * that is plainly low-risk. Deleting, moving, running other programs, network
 * downloads, security and system tools, and the memory tool can never be
 * granted: they always ask. A grant is a plain key such as
 * "run_commands:git,npm" or "write_file", so it can be shown and revoked.
 */
export type GrantScope = "chat" | "always";

const NEVER_PROGRAMS = new Set([
	"rm", "rmdir", "rd", "del", "erase", "remove-item", "ri",
	"mv", "move", "move-item", "mi", "ren", "rename", "rename-item", "rni",
	"format", "diskpart", "reg", "regedit", "shutdown", "restart-computer", "stop-computer",
	"sc", "net", "netsh", "takeown", "icacls", "cipher", "schtasks", "wmic", "taskkill", "stop-process",
	"curl", "wget", "invoke-webrequest", "iwr", "invoke-restmethod", "irm",
	"iex", "invoke-expression", "powershell", "pwsh", "cmd", "bash", "sh", "wsl",
	"start-process", "start", "sudo", "runas", "set-executionpolicy",
]);
const NEVER_TOOLS =
	/delete|remove|exec|shell|browser|send|email|mail|pay|purchase|remember|credential|secret|install/i;
const RISKY_TEXT =
	/-enc(odedcommand)?\b|\|\s*(iex|sh|bash)\b|>\s*[A-Za-z]:|\bgit\s+(push|reset|clean|checkout\s+--|rebase|filter)/i;

function program(word: string): string {
	return word.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
}

function commandPrograms(input: unknown): string[] | null {
	const progs = new Set<string>();
	const commands = commandsFrom(input);
	if (commands.length === 0) return null;
	for (const command of commands) {
		if (RISKY_TEXT.test(command)) return null;
		for (const step of words(command)) {
			const first = step[0];
			if (!first) continue;
			const p = program(first);
			if (!p || NEVER_PROGRAMS.has(p) || /[$()@{}`]/.test(first)) return null;
			progs.add(p);
		}
	}
	return progs.size ? [...progs].sort() : null;
}

/** The key a grant is stored under, or null when this step must always ask. */
export function grantKey(toolName: string, input: unknown): string | null {
	if (toolName === "run_commands") {
		const progs = commandPrograms(input);
		return progs ? `run_commands:${progs.join(",")}` : null;
	}
	if (!toolName || NEVER_TOOLS.test(toolName)) return null;
	return toolName;
}

/** Plain words for the key: "git and npm commands". */
export function grantLabel(key: string): string {
	if (key.startsWith("run_commands:")) {
		const list = key.slice("run_commands:".length).split(",");
		const names =
			list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0];
		return `${names} commands`;
	}
	return `${key.replace(/[_-]+/g, " ")} steps`;
}

const sessionGrants = new Map<string, Set<string>>();
export const ALWAYS_GRANTS_STORE_NAME = "rogue.approval-grants.v1";
export type AlwaysGrant = { key: string; addedAt: number };

function readAlways(): AlwaysGrant[] {
	try {
		const raw = JSON.parse(window.localStorage.getItem(ALWAYS_GRANTS_STORE_NAME) ?? "[]");
		return Array.isArray(raw)
			? raw.filter((g): g is AlwaysGrant => typeof g?.key === "string")
			: [];
	} catch {
		return [];
	}
}
function writeAlways(grants: AlwaysGrant[]): void {
	try {
		window.localStorage.setItem(ALWAYS_GRANTS_STORE_NAME, JSON.stringify(grants));
	} catch {
		// Without storage an "always" lasts only for this chat.
	}
}

export function addGrant(scope: GrantScope, sessionId: string, key: string, now = Date.now()): void {
	if (scope === "chat") {
		const set = sessionGrants.get(sessionId) ?? new Set<string>();
		set.add(key);
		sessionGrants.set(sessionId, set);
		return;
	}
	const all = readAlways();
	if (!all.some((g) => g.key === key)) writeAlways([...all, { key, addedAt: now }]);
}

export function hasGrant(sessionId: string, key: string): boolean {
	return sessionGrants.get(sessionId)?.has(key) === true || readAlways().some((g) => g.key === key);
}

export function listAlwaysGrants(): AlwaysGrant[] {
	return readAlways();
}

export function revokeAlwaysGrant(key: string): void {
	writeAlways(readAlways().filter((g) => g.key !== key));
}

export function clearChatGrants(sessionId: string): void {
	sessionGrants.delete(sessionId);
}
