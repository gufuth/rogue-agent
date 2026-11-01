/**
 * Protected paths and the hard-block list.
 *
 * Two safety nets that apply in both access modes (full and guarded):
 *
 * 1. Protected paths: edits or commands that touch git internals, credential
 *    folders, shell profiles, startup folders or Rogue Agent's own settings
 *    always need the user's approval, even with auto-approve on. The agent
 *    must not be able to quietly change how the machine or the app starts.
 * 2. Hard block: a short list of commands that wipe a drive, a profile or the
 *    system is refused outright. Approval does not unlock them.
 *
 * Plain pattern matching, like the rest of the approval floor: a match is
 * never a claim that something is dangerous, and passing is never a claim
 * that it is safe.
 */

/** Lowercase, forward slashes, no surrounding quotes. */
export function normalizePathText(text: string): string {
	return text.replace(/\\/g, "/").toLowerCase();
}

type PathRule = { label: string; pattern: RegExp };

// Tested against normalizePathText output, so only forward slashes appear.
export const PROTECTED_PATH_RULES: readonly PathRule[] = [
	{
		label: "git internals",
		pattern: /(?:^|[\s"'=/])\.git(?:\/|$|["'\s])/,
	},
	{
		label: "credential folder",
		pattern: /\/\.(?:ssh|aws|gnupg|azure|kube)(?:\/|$|["'\s])/,
	},
	{
		label: "shell profile",
		pattern:
			/(?:^|[\s"'=/])(?:microsoft\.powershell_profile\.ps1|microsoft\.vscode_profile\.ps1|profile\.ps1|\.bashrc|\.bash_profile|\.zshrc|\.zprofile|\.profile|\.gitconfig)(?:$|["'\s;|&)])|\$profile\b/,
	},
	{
		label: "startup folder",
		pattern: /\/start menu\/programs\/startup(?:\/|$|["'\s])/,
	},
	{
		label: "Rogue Agent settings",
		pattern:
			/\/rogueagent\/(?:cline\/)?data\/settings(?:\/|$|["'\s])|cline_mcp_(?:settings|approved)\.json/,
	},
];

/** The first protected-path rule the text matches, or undefined. */
export function matchProtectedPath(text: string): string | undefined {
	const normalized = normalizePathText(text);
	for (const rule of PROTECTED_PATH_RULES) {
		if (rule.pattern.test(normalized)) return rule.label;
	}
	return undefined;
}

/** File paths named by an apply_patch payload. */
export function patchTargetPaths(patch: string): string[] {
	const paths: string[] = [];
	for (const line of patch.split(/\r?\n/)) {
		const match = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/);
		if (match?.[1]) paths.push(match[1]);
	}
	return paths;
}

// ---------------------------------------------------------------------------
// Hard block
// ---------------------------------------------------------------------------

const RECURSIVE_DELETE = [
	/\brm\s+(?:-[a-z]*r[a-z]*|--recursive)\b/i,
	/\b(?:remove-item|ri|del|erase|rd|rmdir)\b[^\n|;&]*\s(?:-r(?:ecurse)?\b|\/s\b)/i,
	/\bshutil\.rmtree\b|\bfs\.rm(?:sync)?\b[^\n]*recursive/i,
];

/**
 * A target that is a whole drive, the filesystem root, a home or profile
 * root, or a core system folder. Matches one whitespace- or quote-delimited
 * token, so `C:\Users\me\project\node_modules` does not match.
 */
const CRITICAL_TARGET = new RegExp(
	"(?:^|[\\s\"'])(?:" +
		[
			"\\/\\*?",
			"~[\\\\/]?\\*?",
			"\\$home[\\\\/]?\\*?",
			"\\$env:userprofile[\\\\/]?\\*?",
			"%userprofile%[\\\\/]?\\*?",
			"[a-z]:[\\\\/]?\\*?",
			"[a-z]:[\\\\/]windows(?:[\\\\/]system32)?[\\\\/]?\\*?",
			"[a-z]:[\\\\/]program files(?: \\(x86\\))?[\\\\/]?\\*?",
			"[a-z]:[\\\\/]users[\\\\/]?\\*?",
			"[a-z]:[\\\\/]users[\\\\/][^\\\\/\\s\"']+[\\\\/]?\\*?",
		].join("|") +
		")(?=$|[\\s\"';|&)])",
	"i",
);

type BlockRule = { label: string; test: (text: string) => boolean };

export const HARD_BLOCK_RULES: readonly BlockRule[] = [
	{
		label: "deleting a drive, profile or system folder",
		test: (text) =>
			RECURSIVE_DELETE.some((p) => p.test(text)) && CRITICAL_TARGET.test(text),
	},
	{
		label: "wiping or formatting a disk",
		test: (text) =>
			/\bformat(?:\.com)?\s+[a-z]:|\bformat-volume\b|\bclear-disk\b|\binitialize-disk\b|\bmkfs(?:\.\w+)?\b|\bcipher\s+\/w\b|\bdd\s+[^\n]*\bof=\/dev\//i.test(
				text,
			) ||
			(/\bdiskpart\b/i.test(text) && /\b(?:clean|format)\b/i.test(text)),
	},
	{
		label: "destroying backups or boot settings",
		test: (text) =>
			/\bvssadmin(?:\.exe)?\s+delete\s+shadows\b|\bwbadmin(?:\.exe)?\s+delete\b|\bbcdedit(?:\.exe)?\s+\/(?:delete|deletevalue)\b/i.test(
				text,
			),
	},
	{
		label: "fork bomb",
		test: (text) => /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(text),
	},
];

/** The first hard-block rule a command matches, or undefined. */
export function matchHardBlock(command: string): string | undefined {
	for (const rule of HARD_BLOCK_RULES) {
		if (rule.test(command)) return rule.label;
	}
	return undefined;
}
