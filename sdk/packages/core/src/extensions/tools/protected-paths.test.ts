import { describe, expect, it } from "vitest";
import { createCommandApprovalFloorExtension } from "./command-approval-floor";
import {
	matchHardBlock,
	matchProtectedPath,
	patchTargetPaths,
} from "./protected-paths";

describe("matchProtectedPath", () => {
	it.each([
		["C:\\Users\\me\\repo\\.git\\hooks\\pre-commit", "git internals"],
		["/home/me/repo/.git/config", "git internals"],
		["C:\\Users\\me\\.ssh\\config", "credential folder"],
		["C:\\Users\\me\\.aws\\config", "credential folder"],
		[
			"C:\\Users\\me\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1",
			"shell profile",
		],
		["echo x >> ~/.bashrc", "shell profile"],
		["Add-Content $PROFILE 'iex x'", "shell profile"],
		[
			"C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\x.bat",
			"startup folder",
		],
		[
			"C:\\Users\\me\\AppData\\Local\\RogueAgent\\cline\\data\\settings\\access.json",
			"Rogue Agent settings",
		],
		["C:\\x\\cline_mcp_settings.json", "Rogue Agent settings"],
	])("flags %s", (text, label) => {
		expect(matchProtectedPath(text)).toBe(label);
	});

	it.each([
		"C:\\Users\\me\\repo\\.gitignore",
		"C:\\Users\\me\\repo\\.github\\workflows\\ci.yml",
		"C:\\Users\\me\\repo\\src\\access.json",
		"git status",
		"npm test",
		"C:\\Users\\me\\repo\\README.md",
	])("leaves %s alone", (text) => {
		expect(matchProtectedPath(text)).toBeUndefined();
	});
});

describe("matchHardBlock", () => {
	it.each([
		"rm -rf /",
		"rm -rf /*",
		"rm -rf ~",
		"rm -rf $HOME",
		"Remove-Item -Recurse -Force C:\\",
		"Remove-Item -Recurse -Force C:\\Windows",
		"Remove-Item -Recurse -Force 'C:\\Program Files'",
		"Remove-Item -Recurse -Force C:\\Users\\me",
		"Remove-Item -Recurse -Force $env:USERPROFILE",
		"rd /s /q C:\\",
		"echo hi; rm -rf /",
		"format C: /q",
		"Clear-Disk -Number 1 -RemoveData",
		"vssadmin delete shadows /all /quiet",
		"bcdedit /delete {current}",
		"dd if=/dev/zero of=/dev/sda",
		":(){ :|:& };:",
	])("blocks %s", (command) => {
		expect(matchHardBlock(command)).toBeDefined();
	});

	it.each([
		"rm -rf node_modules",
		"rm -rf ./dist",
		"Remove-Item -Recurse -Force C:\\Users\\me\\project\\node_modules",
		"Remove-Item -Recurse -Force .\\build",
		"rd /s /q build",
		"dir C:\\",
		"git status",
		"npm run clean",
	])("lets %s through", (command) => {
		expect(matchHardBlock(command)).toBeUndefined();
	});
});

describe("patchTargetPaths", () => {
	it("lists every file header in a patch", () => {
		const patch = [
			"*** Begin Patch",
			"*** Update File: C:\\a\\.git\\config",
			"@@",
			"-x",
			"+y",
			"*** Add File: C:\\a\\b.txt",
			"*** End Patch",
		].join("\n");
		expect(patchTargetPaths(patch)).toEqual([
			"C:\\a\\.git\\config",
			"C:\\a\\b.txt",
		]);
	});
});

describe("the floor hook with protected paths and hard blocks", () => {
	const hook = createCommandApprovalFloorExtension().hooks?.beforeTool as (
		context: unknown,
	) => unknown;
	const call = (name: string, input: unknown) =>
		hook({ tool: { name }, input, toolCall: { toolCallId: "t" }, snapshot: {} });

	for (const mode of ["full", "guarded"]) {
		it(`skips a hard-blocked command in ${mode} mode`, () => {
			process.env.ROGUE_ACCESS_MODE = mode;
			try {
				const result = call("run_commands", { commands: ["rm -rf /"] }) as {
					skip?: boolean;
					reason?: string;
				};
				expect(result.skip).toBe(true);
				expect(result.reason).toMatch(/never allowed/);
			} finally {
				delete process.env.ROGUE_ACCESS_MODE;
			}
		});
		it(`asks before touching a protected path in ${mode} mode`, () => {
			process.env.ROGUE_ACCESS_MODE = mode;
			try {
				expect(
					call("run_commands", { commands: ["type C:\\Users\\me\\.ssh\\config"] }),
				).toEqual({ policy: { autoApprove: false } });
				expect(
					call("editor", { path: "C:\\Users\\me\\repo\\.git\\config" }),
				).toEqual({ policy: { autoApprove: false } });
				expect(
					call("apply_patch", {
						input: "*** Begin Patch\n*** Update File: C:\\a\\.bashrc\n*** End Patch",
					}),
				).toEqual({ policy: { autoApprove: false } });
			} finally {
				delete process.env.ROGUE_ACCESS_MODE;
			}
		});
	}

	it("does not interfere with ordinary edits", () => {
		expect(
			call("editor", { path: "C:\\Users\\me\\repo\\src\\index.ts" }),
		).toBeUndefined();
	});
});
