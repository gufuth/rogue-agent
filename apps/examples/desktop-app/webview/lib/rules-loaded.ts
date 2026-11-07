export type RuleSource = { name: string; path: string; instructions: string };

export type LoadedRuleFile = {
	name: string;
	path: string;
	scope: "project" | "global";
	/** Rough size in tokens (4 characters each). */
	tokens: number;
	/** Big enough to crowd the context window on every turn. */
	long: boolean;
	empty: boolean;
};

/** About 6,000 tokens: past this a single rule file eats real context each turn. */
export const LONG_RULE_FILE_TOKENS = 6000;

function normalize(path: string): string {
	let out = path.split("\\").join("/");
	while (out.endsWith("/")) out = out.slice(0, -1);
	return out;
}

export function describeLoadedRules(
	rules: readonly RuleSource[],
	workspaceRoot: string,
): LoadedRuleFile[] {
	const root = normalize(workspaceRoot);
	return rules.map((rule) => {
		const tokens = Math.ceil(rule.instructions.length / 4);
		const path = normalize(rule.path);
		return {
			name: rule.name,
			path: rule.path,
			scope: root && path.startsWith(`${root}/`) ? "project" : "global",
			tokens,
			long: tokens >= LONG_RULE_FILE_TOKENS,
			empty: rule.instructions.trim().length === 0,
		};
	});
}

/** The short label on the chip: "Rules: 2 files", "Rules: none". */
export function rulesChipLabel(files: readonly LoadedRuleFile[]): string {
	if (files.length === 0) return "Rules: none";
	return `Rules: ${files.length} ${files.length === 1 ? "file" : "files"}`;
}

export function rulesWarnings(files: readonly LoadedRuleFile[]): string[] {
	const out: string[] = [];
	for (const file of files) {
		if (file.empty) out.push(`${file.name} is empty, so it adds nothing.`);
		else if (file.long) {
			out.push(
				`${file.name} is long (about ${file.tokens.toLocaleString("en-US")} tokens) and is read on every turn.`,
			);
		}
	}
	return out;
}
