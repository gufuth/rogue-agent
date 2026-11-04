import { describe, expect, it } from "vitest";
import { describeApprovalTouch } from "./approval-touch-line";

const run = (command: unknown, workspaceRoot = "C:\\work\\proj") =>
	describeApprovalTouch({
		toolName: "run_commands",
		input: command,
		workspaceRoot,
	});

describe("describeApprovalTouch", () => {
	it("says what a recursive delete removes and when it is outside the project", () => {
		expect(run({ commands: ["rm -rf build"] })).toBe(
			"This will delete build and everything inside it.",
		);
		expect(run("Remove-Item -Recurse -Force D:\\old")).toBe(
			"This will delete D:\\old (outside this project) and everything inside it.",
		);
		expect(run("rd /s /q ..\\other")).toContain("outside this project");
	});

	it("reads every step of a chained command", () => {
		const line = run("cd x && mv a.txt b.txt; git push");
		expect(line).toContain("move or rename a.txt to b.txt");
		expect(line).toContain("send commits to a remote server");
	});

	it("handles structured commands with args", () => {
		expect(run({ command: "git", args: ["reset", "--hard"] })).toBe(
			"This will throw away uncommitted changes in the project.",
		);
	});

	it("is never silent about a command it does not recognise", () => {
		expect(run("node build.js")).toContain("run a command on your computer");
	});

	it("describes edits and patches", () => {
		expect(
			describeApprovalTouch({
				toolName: "editor",
				input: { command: "create", path: "src/a.ts" },
			}),
		).toBe("This will create or replace src/a.ts.");
		expect(
			describeApprovalTouch({
				toolName: "apply_patch",
				input:
					"*** Begin Patch\n*** Delete File: old.txt\n*** Update File: b.txt\n*** End Patch",
			}),
		).toBe("This will delete old.txt, change b.txt.");
	});
});
