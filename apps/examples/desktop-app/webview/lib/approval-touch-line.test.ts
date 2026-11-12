import { describe, expect, it } from "vitest";
import { approvalReason, describeApprovalQuestion, describeApprovalTouch } from "./approval-touch-line";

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

	it("never prints script fragments in a delete sentence", () => {
		const line = describeApprovalTouch({
			toolName: "run_commands",
			input: {
				commands: [
					"Remove-Item -Path (Join-Path $dir 'verify.mjs'), (Join-Path $dir 'x.test.mjs') -Force",
				],
			},
			workspaceRoot: "C:\work\proj",
		});
		expect(line).toContain("This will delete");
		expect(line).toContain("verify.mjs");
		expect(line).not.toMatch(/[$()]|Join-Path|,,/);
	});

	it("falls back to plain words when no file can be named", () => {
		const line = describeApprovalTouch({
			toolName: "run_commands",
			input: { commands: ["Remove-Item -Path (Join-Path $dir $name) -Force"] },
		});
		expect(line).toBe(
			"This will delete files. The command works out which ones as it runs.",
		);
	});
});

describe("approval question and reason", () => {
	it("asks one plain question", () => {
		expect(describeApprovalQuestion({ toolName: "run_commands", input: { commands: ["python -m http.server"] } })).toBe(
			"Allow Rogue Agent to start a web server?",
		);
		expect(describeApprovalQuestion({ toolName: "run_commands", input: { commands: ["frobnicate"] } })).toBe(
			"Allow Rogue Agent to run a command on your computer?",
		);
	});

	it("shows a reason only when the model gave one", () => {
		expect(approvalReason({ commands: ["ls"] })).toBeNull();
		expect(approvalReason({ commands: ["ls"], reason: "Cleaning up the test folder" })).toBe(
			"Cleaning up the test folder",
		);
		expect(approvalReason({ reason: "x".repeat(300) })?.length).toBeLessThanOrEqual(140);
	});
});
