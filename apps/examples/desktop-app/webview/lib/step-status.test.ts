import { describe, expect, it } from "vitest";
import { stepLabelForTool, UNKNOWN_STEP_LABEL } from "./step-status";

describe("stepLabelForTool", () => {
	it.each([
		["read_files", "Reading files"],
		["editor", "Editing files"],
		["apply_patch", "Editing files"],
		["run_commands", "Running a command"],
		["search_codebase", "Searching the project's files"],
		["search_web", "Searching the web"],
		["fetch_web_content", "Fetching a web page"],
		["RUN_COMMANDS", "Running a command"],
	])("%s -> %s", (name, label) => expect(stepLabelForTool(name)).toBe(label));

	it.each(["spawn_agent", "mcp__x__y", "browser", "", undefined])(
		"%s falls back to the generic label",
		(name) => expect(stepLabelForTool(name)).toBe(UNKNOWN_STEP_LABEL),
	);
});
