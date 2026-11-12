import { describe, expect, it } from "vitest";
import { describeApprovalQuestion } from "./approval-touch-line";

describe("approval question with Windows paths (wave 13, item 24b)", () => {
	it("names only the file and its folder, not the whole path", () => {
		const q = describeApprovalQuestion({
			toolName: "run_commands",
			input: "Remove-Item D:\\project\\src\\app.ts",
			workspaceRoot: "D:\\project",
		});
		expect(q).toContain("app.ts");
		expect(q).toContain("src");
		expect(q).not.toContain("D:\\project");
	});

	it("names the folder for a recursive delete with backslashes", () => {
		const q = describeApprovalQuestion({
			toolName: "run_commands",
			input: "Remove-Item -Recurse -Force D:\\project\\build",
			workspaceRoot: "D:\\project",
		});
		expect(q).toContain("build");
		expect(q).not.toContain("\\");
	});

	it("still works with forward slashes", () => {
		const q = describeApprovalQuestion({
			toolName: "run_commands",
			input: "rm src/app.ts",
			workspaceRoot: "/p",
		});
		expect(q).toContain("app.ts");
		expect(q).toContain("src");
	});
});
