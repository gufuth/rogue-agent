/**
 * Plain names for the built-in tools in Customize > Tools. The code name stays
 * visible small and on hover; this is only the name a person reads first.
 */
const PLAIN: Record<string, string> = {
	read_files: "Read files",
	editor: "Edit files",
	apply_patch: "Edit files",
	run_commands: "Run commands",
	search_codebase: "Search the project",
	search_web: "Search the web",
	web_search: "Search the web",
	fetch_web_content: "Read a web page",
	set_plan: "Make a plan",
	update_stage: "Update the plan",
	skills: "Use a skill",
	ask_question: "Ask you a question",
	submit_and_exit: "Finish the task",
};

/** A plain name for a tool code name; an unknown snake_case name becomes spaced words. */
export function toolPlainName(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) return "";
	const known = PLAIN[trimmed.toLowerCase()];
	if (known) return known;
	if (!/^[a-z0-9]+(?:[_-][a-z0-9]+)+$/.test(trimmed)) return trimmed;
	const spaced = trimmed.replace(/[_-]+/g, " ");
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
