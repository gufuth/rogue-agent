import { describe, expect, it } from "vitest";
import {
	classifyCommand,
	pickSpyLine,
	SPY_LINES,
	spyLineKeyForToolCall,
	stepLabelForTool,
	UNKNOWN_STEP_LABEL,
} from "./step-status";

const ok = [{ query: "x", result: "out", success: true }];
const failed = [{ query: "x", result: "", error: "Command exited with code 1", success: false }];
const call = (command: string, result: unknown) => ({
	toolName: "run_commands",
	input: { commands: [command] },
	result,
});

describe("stepLabelForTool", () => {
	it.each([
		["read_files", "Reading files"],
		["editor", "Editing files"],
		["apply_patch", "Editing files"],
		["run_commands", "Running a command"],
		["search_codebase", "Searching the code"],
		["search_web", "Searching the web"],
		["fetch_web_content", "Fetching a web page"],
		["RUN_COMMANDS", "Running a command"],
	])("%s -> %s", (name, label) => expect(stepLabelForTool(name)).toBe(label));

	it.each(["spawn_agent", "mcp__x__y", "browser", "", undefined])(
		"%s falls back to the generic label",
		(name) => expect(stepLabelForTool(name)).toBe(UNKNOWN_STEP_LABEL),
	);
});

describe("classifyCommand", () => {
	it.each([
		["git log --oneline -5", "history"],
		["git show HEAD", "history"],
		["git blame src/a.ts", "history"],
		["git switch -c feature/x", "branch"],
		["git checkout -b fix-1 main", "branch"],
		["git branch topic", "branch"],
		["bun test", "tests"],
		["npm test", "tests"],
		["pnpm run test", "tests"],
		["yarn test --silent", "tests"],
		["npx vitest run", "tests"],
		["jest --ci", "tests"],
		["pytest -q", "tests"],
		["python -m pytest", "tests"],
		["cargo test", "tests"],
		["go test ./...", "tests"],
	])("%s -> %s", (command, key) => expect(classifyCommand(command)).toBe(key));

	it.each([
		"git log | head",
		"git log && git status",
		"npm test || true",
		"npm test; echo done",
		"git branch",
		"git branch -d old",
		"git switch main",
		"git checkout feature",
		"git status",
		"bun run build",
		"echo `git log`",
		"git log\nnpm test",
		"",
	])("ignores %j", (command) => expect(classifyCommand(command)).toBeNull());
});

describe("spyLineKeyForToolCall", () => {
	it("shows commit history while the call runs and after exit 0", () => {
		expect(spyLineKeyForToolCall(call("git log -3", undefined))).toBe("history");
		expect(spyLineKeyForToolCall(call("git log -3", ok))).toBe("history");
	});
	it("drops commit history when the command failed", () => {
		expect(spyLineKeyForToolCall(call("git log -3", failed))).toBeNull();
	});
	it("waits for exit 0 before the branch and test lines", () => {
		expect(spyLineKeyForToolCall(call("git switch -c x", undefined))).toBeNull();
		expect(spyLineKeyForToolCall(call("git switch -c x", ok))).toBe("branch");
		expect(spyLineKeyForToolCall(call("npm test", undefined))).toBeNull();
		expect(spyLineKeyForToolCall(call("npm test", ok))).toBe("tests");
	});
	it("a non-zero exit never yields the tests line", () => {
		expect(spyLineKeyForToolCall(call("npm test", failed))).toBeNull();
		expect(
			spyLineKeyForToolCall({ ...call("npm test", ok), isError: true }),
		).toBeNull();
		expect(
			spyLineKeyForToolCall(
				call("npm test", [{ query: "x", result: "", success: true, error: "boom" }]),
			),
		).toBeNull();
	});
	it("ignores multi-command calls and other tools", () => {
		expect(
			spyLineKeyForToolCall({
				toolName: "run_commands",
				input: { commands: ["npm test", "git log"] },
				result: ok,
			}),
		).toBeNull();
		expect(
			spyLineKeyForToolCall({ ...call("npm test", ok), toolName: "read_files" }),
		).toBeNull();
	});
	it("reads JSON-string input and result", () => {
		expect(
			spyLineKeyForToolCall({
				toolName: "run_commands",
				input: JSON.stringify({ commands: ["pytest"] }),
				result: JSON.stringify(ok),
			}),
		).toBe("tests");
	});
});

describe("pickSpyLine", () => {
	it("shows the line for the last call", () => {
		expect(pickSpyLine([null, "tests"])).toBe(SPY_LINES.tests);
	});
	it("shows each line at most once per run", () => {
		expect(pickSpyLine(["tests", null, "tests"])).toBeNull();
	});
	it("never shows two lines back to back", () => {
		expect(pickSpyLine(["history", "tests"])).toBeNull();
		expect(pickSpyLine(["history", null, "tests"])).toBe(SPY_LINES.tests);
	});
	it("returns null for no calls or a plain last call", () => {
		expect(pickSpyLine([])).toBeNull();
		expect(pickSpyLine(["tests", null])).toBeNull();
	});
});
