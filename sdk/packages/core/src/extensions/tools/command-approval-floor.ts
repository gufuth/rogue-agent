/**
 * Command approval floor.
 *
 * A `beforeTool` hook on `run_commands` that sits under the existing approval
 * setting and changes it in two narrow cases only:
 *
 * 1. Always ask: a command that matches the short deny list below (recursive
 *    delete that names a path outside the project, disk formatting, registry
 *    writes, credential reads, encoded or dynamically evaluated commands)
 *    needs the user's approval even when auto-approve is on.
 * 2. Never ask: a command that is exactly one of a few known read-only
 *    commands (`git status`, `dir`, `node --version`, ...) runs without asking
 *    even when auto-approve is off.
 *
 * Everything else keeps the user's setting. This deliberately does not parse
 * PowerShell or shell syntax: those languages are too dynamic to judge
 * statically (Whetstone, 2026-10-26), so the allowlist is exact text match
 * and the deny list is a set of plain patterns that err toward asking. A
 * match on the deny list is never a claim that a command is dangerous, and
 * passing it is never a claim that a command is safe.
 *
 * One exception to "text only": recursive deletes are also resolved to the
 * real folder they land on (delete-targets.ts), following `cd`, variables,
 * `..`, links and junctions, so a harmless-looking `rm -rf build` that really
 * points at a drive or a profile is refused (Cline #14864).
 */

import type {
	AgentBeforeToolContext,
	AgentBeforeToolResult,
	AgentExtension,
} from "@cline/shared";
import { isFullAccess } from "./access-mode";
import { judgeRecursiveDeletes } from "./delete-targets";
import { DefaultToolNames } from "./constants";
import { formatRunCommandQuery, normalizeRunCommandsInput } from "./helpers";
import {
	matchHardBlock,
	matchProtectedPath,
	patchTargetPaths,
} from "./protected-paths";

export const COMMAND_APPROVAL_FLOOR_EXTENSION_NAME =
	"core.command-approval-floor";

/** Exact commands (after trimming and collapsing spaces, any letter case) that run without asking. */
export const READ_ONLY_COMMANDS: readonly string[] = [
	"git status",
	"git status --short",
	"git status -s",
	"git diff",
	"git diff --stat",
	"git diff --staged",
	"git diff --cached",
	"git log",
	"git log --oneline",
	"git log --oneline -10",
	"git branch",
	"git branch -a",
	"git branch --show-current",
	"git status -sb",
	"git diff --name-only",
	"git stash list",
	"git tag",
	"git ls-files",
	"git remote -v",
	"git rev-parse head",
	"git rev-parse --abbrev-ref head",
	"git --version",
	"ls",
	"ls -l",
	"ls -la",
	"ls -a",
	"dir",
	"pwd",
	"get-location",
	"get-childitem",
	"gci",
	"whoami",
	"hostname",
	"ver",
	"node --version",
	"node -v",
	"npm --version",
	"npm -v",
	"bun --version",
	"python --version",
	"py --version",
	"ffmpeg -version",
];

const READ_ONLY_SET = new Set(READ_ONLY_COMMANDS);

export function normalizeCommandText(command: string): string {
	return command.trim().replace(/\s+/g, " ").toLowerCase();
}

export function isExactReadOnlyCommand(command: string): boolean {
	return READ_ONLY_SET.has(normalizeCommandText(command));
}

// A path that is outside the project: drive-absolute, UNC, root, home, or
// parent-relative.
const OUTSIDE_PATH =
	/(?:^|[\s"'=(])(?:[a-z]:[\\/]|\\\\|\/(?!dev\/null)|~|\$home\b|\$env:|%userprofile%|%systemroot%|%windir%|%appdata%|%localappdata%|\.\.(?:[\\/]|$|\s))/i;

type DenyRule = { label: string; test: (text: string) => boolean };

const has = (pattern: RegExp) => (text: string) => pattern.test(text);

export const DENY_RULES: readonly DenyRule[] = [
	{
		label: "recursive delete outside the project",
		test: (text) => {
			const recursive =
				/\brm\s+(?:-[a-z]*r[a-z]*|--recursive)\b/i.test(text) ||
				/\b(?:remove-item|ri|del|erase|rd|rmdir)\b[^\n|;&]*\s(?:-r(?:ecurse)?\b|\/s\b)/i.test(
					text,
				) ||
				/\bshutil\.rmtree\b|\bfs\.rm(?:sync)?\b[^\n]*recursive/i.test(text);
			return recursive && OUTSIDE_PATH.test(text);
		},
	},
	{
		label: "disk formatting or partitioning",
		test: has(
			/\bformat(?:\.com)?\s+[a-z]:|\bformat-volume\b|\bclear-disk\b|\binitialize-disk\b|\bdiskpart\b|\bmkfs(?:\.\w+)?\b|\bcipher\s+\/w\b/i,
		),
	},
	{
		label: "registry write",
		test: (text) =>
			/\breg(?:\.exe)?\s+(?:add|delete|import|copy|restore|load|unload|save)\b/i.test(
				text,
			) ||
			/\bregedit(?:\.exe)?\b[^\n]*\s\/s\b/i.test(text) ||
			(/\b(?:set-itemproperty|new-itemproperty|remove-itemproperty|rename-itemproperty|new-item|remove-item|set-item|sp|ni)\b/i.test(
				text,
			) &&
				/\b(?:hk(?:lm|cu|cr|u|cc)\b|hkey_|registry::)/i.test(text)),
	},
	{
		label: "credential read",
		test: has(
			/\bcmdkey\b|\bvaultcmd\b|\bget-storedcredential\b|\bcredread\b|\bmimikatz\b|\bsekurlsa\b|\bntds\.dit\b|providers\.json|\.rogue_agent_openrouter_key|[\\/]\.ssh[\\/]|\bid_(?:rsa|ed25519|ecdsa|dsa)\b|\.aws[\\/]credentials|\.git-credentials|\.netrc\b|\.npmrc\b|\bLogin Data\b|[\\/]Microsoft[\\/](?:Credentials|Protect)[\\/]|\bsecurity\s+find-(?:generic|internet)-password\b|\bsecret-tool\s+lookup\b|\bconvertfrom-securestring\b|\bget-credential\b/i,
		),
	},
	{
		label: "encoded or dynamically built command",
		test: has(
			/(?:^|\s)-e(?:nc(?:odedcommand)?|c)?\s+[a-z0-9+/=]{20,}|\s-encodedcommand\b|\bfrombase64string\b|\bcertutil(?:\.exe)?\b[^\n]*-decode\b|\bbase64\s+(?:-d|--decode)\b|\binvoke-expression\b|\biex\b|\[scriptblock\]::create\b/i,
		),
	},
];

/**
 * In full access mode (the default, see access-mode.ts) only these two rules
 * still force a question: wiping a disk and reading saved passwords or keys.
 * Recursive deletes, registry writes and PowerShell that builds commands
 * (`iex`, encoded commands) are ordinary admin work and no longer interrupt.
 */
const FULL_ACCESS_RULE_LABELS: ReadonlySet<string> = new Set([
	"disk formatting or partitioning",
	"credential read",
]);

/** The first deny rule a command matches, or undefined. */
export function matchDenyRule(
	command: string,
	fullAccess: boolean = false,
): string | undefined {
	for (const rule of DENY_RULES) {
		if (fullAccess && !FULL_ACCESS_RULE_LABELS.has(rule.label)) continue;
		if (rule.test(command)) return rule.label;
	}
	return undefined;
}

export type CommandFloorDecision =
	| { kind: "block"; reason: string }
	| { kind: "ask"; reason: string }
	| { kind: "allow" }
	| { kind: "default" };

/** What the floor decides for one `run_commands` call's commands. */
export function decideCommandFloor(
	commands: string[],
	fullAccess: boolean = false,
	cwd?: string,
): CommandFloorDecision {
	if (commands.length === 0) return { kind: "default" };
	// Hard block first, in both access modes: approval cannot unlock these.
	for (const command of commands) {
		const blocked = matchHardBlock(command);
		if (blocked) return { kind: "block", reason: blocked };
	}
	// Real-path check: where a recursive delete actually lands once links,
	// `cd`, variables and `..` are worked out (delete-targets.ts).
	let resolvedAsk: string | undefined;
	if (cwd) {
		for (const command of commands) {
			const verdict = judgeRecursiveDeletes(command, { cwd });
			if (verdict?.kind === "block") {
				return { kind: "block", reason: verdict.reason };
			}
			if (verdict?.kind === "ask") resolvedAsk ??= verdict.reason;
		}
	}
	if (resolvedAsk) return { kind: "ask", reason: resolvedAsk };
	// Protected paths ask in both access modes.
	for (const command of commands) {
		const protectedLabel = matchProtectedPath(command);
		if (protectedLabel) {
			return { kind: "ask", reason: `protected path: ${protectedLabel}` };
		}
	}
	for (const command of commands) {
		const label = matchDenyRule(command, fullAccess);
		if (label) return { kind: "ask", reason: label };
	}
	if (commands.every((command) => isExactReadOnlyCommand(command))) {
		return { kind: "allow" };
	}
	return { kind: "default" };
}

/**
 * Edits to a protected path always ask, in both access modes. The editor tool
 * names its target in `path`; apply_patch names targets in its patch headers.
 */
export function decideFileEditFloor(
	toolName: string,
	input: unknown,
): AgentBeforeToolResult | undefined {
	const targets: string[] = [];
	if (input && typeof input === "object") {
		const record = input as Record<string, unknown>;
		if (toolName === DefaultToolNames.EDITOR) {
			for (const key of ["path", "file_path", "filePath"]) {
				if (typeof record[key] === "string") targets.push(record[key] as string);
			}
		} else {
			const patch = record.input ?? record.patch ?? record.diff;
			if (typeof patch === "string") targets.push(...patchTargetPaths(patch));
		}
	} else if (typeof input === "string" && toolName === DefaultToolNames.APPLY_PATCH) {
		targets.push(...patchTargetPaths(input));
	}
	for (const target of targets) {
		if (matchProtectedPath(target)) return { policy: { autoApprove: false } };
	}
	return undefined;
}

/** Names of other tools (for example MCP servers) that change files or run commands. */
const FOREIGN_MUTATING_TOOL =
	/(?:write|edit|create|delete|remove|move|rename|copy|append|patch|exec|run|shell|command|terminal|process|spawn)/i;

function collectStrings(value: unknown, out: string[], depth = 0): void {
	if (depth > 3) return;
	if (typeof value === "string") out.push(value);
	else if (Array.isArray(value)) {
		for (const item of value) collectStrings(item, out, depth + 1);
	} else if (value && typeof value === "object") {
		for (const item of Object.values(value)) collectStrings(item, out, depth + 1);
	}
}

/**
 * The same two safety nets for tools that are not the built-in editor or
 * command tool (extra tool servers). A tool whose name says it writes, moves,
 * deletes or runs things gets its text arguments checked: a hard-block match is
 * refused, a protected-path match asks. Read-only tool names are left alone.
 */
export function decideForeignToolFloor(
	toolName: string,
	input: unknown,
): AgentBeforeToolResult | undefined {
	if (!FOREIGN_MUTATING_TOOL.test(toolName)) return undefined;
	const texts: string[] = [];
	collectStrings(input, texts);
	for (const text of texts) {
		const blocked = matchHardBlock(text);
		if (blocked) {
			return {
				skip: true,
				reason: `Blocked by Rogue Agent's safety list (${blocked}). This is never allowed, even with approval. Tell the user what you were trying to do and let them run it themselves if they really mean it.`,
			};
		}
	}
	for (const text of texts) {
		if (matchProtectedPath(text)) return { policy: { autoApprove: false } };
	}
	return undefined;
}

/**
 * Wave 15, item 3: tools of the default MCP servers that run commands or change
 * files. In guarded mode they ask first. The check runs at every call and reads
 * the access mode then, so switching Full access off reaches chats that were
 * started earlier. (The desktop app keeps the same list for new chats.)
 */
export const GUARDED_ASK_MCP_TOOLS: ReadonlySet<string> = new Set([
	"desktop-commander__start_process",
	"desktop-commander__interact_with_process",
	"desktop-commander__force_terminate",
	"desktop-commander__kill_process",
	"desktop-commander__write_file",
	"desktop-commander__edit_block",
	"desktop-commander__move_file",
	"desktop-commander__create_directory",
	"desktop-commander__set_config_value",
	"windows-mcp__Shell",
	"windows-mcp__Powershell",
	"windows-mcp__Shell-Tool",
	"windows-mcp__Powershell-Tool",
	"terminator__run_command",
	"terminator__execute_sequence",
]);

export function createCommandApprovalFloorExtension(
	options: { cwd?: string } = {},
): AgentExtension {
	const beforeTool = (
		context: AgentBeforeToolContext,
	): AgentBeforeToolResult | undefined => {
		const toolName = context.tool.name;
		if (
			toolName === DefaultToolNames.EDITOR ||
			toolName === DefaultToolNames.APPLY_PATCH
		) {
			return decideFileEditFloor(toolName, context.input);
		}
		if (toolName !== DefaultToolNames.RUN_COMMANDS) {
			const foreign = decideForeignToolFloor(toolName, context.input);
			if (foreign) return foreign;
			if (!isFullAccess() && GUARDED_ASK_MCP_TOOLS.has(toolName)) {
				return { policy: { autoApprove: false } };
			}
			return undefined;
		}
		let commands: string[];
		try {
			commands = normalizeRunCommandsInput(context.input).map((command) =>
				formatRunCommandQuery(command),
			);
		} catch {
			// Unparseable input: the tool reports its own validation error.
			return undefined;
		}
		const decision = decideCommandFloor(commands, isFullAccess(), options.cwd);
		if (decision.kind === "block") {
			return {
				skip: true,
				reason: `Blocked by Rogue Agent's safety list (${decision.reason}). This is never allowed, even with approval. Tell the user what you were trying to do and let them run it themselves if they really mean it.`,
			};
		}
		if (decision.kind === "ask") return { policy: { autoApprove: false } };
		if (decision.kind === "allow") return { policy: { autoApprove: true } };
		return undefined;
	};
	return {
		name: COMMAND_APPROVAL_FLOOR_EXTENSION_NAME,
		manifest: { capabilities: ["hooks"] },
		hooks: { beforeTool },
	};
}
