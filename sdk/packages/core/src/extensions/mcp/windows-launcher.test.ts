import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	buildCmdExeCommandLine,
	planStdioSpawn,
	quoteWindowsArgument,
} from "./windows-launcher";

const HOSTILE_ARGS = [
	"a&b",
	"x|y",
	"^c",
	"%PATH%",
	"100%",
	"he said \"hi\"",
	"with space & more",
	"(paren)",
	"!bang!",
	"<in>out",
	"a,b;c=d",
	"back\\slash\\",
	"trail\\ ",
	"",
];

/** Remove every caret-escaped pair; whatever remains is what cmd.exe would parse. */
function stripEscapedPairs(line: string): string {
	return line.replace(/\^./g, "");
}

describe("quoteWindowsArgument / buildCmdExeCommandLine (pure, any OS)", () => {
	it("quotes arguments that carry cmd metacharacters", () => {
		expect(quoteWindowsArgument("plain")).toBe("plain");
		expect(quoteWindowsArgument("a&b")).toBe('"a&b"');
		expect(quoteWindowsArgument("")).toBe('""');
		expect(quoteWindowsArgument('say "x"')).toBe('"say \\"x\\""');
		expect(quoteWindowsArgument("dir\\")).toBe("dir\\");
		expect(quoteWindowsArgument("my dir\\")).toBe('"my dir\\\\"');
	});

	it("caret-escapes & | ^ % so none of them is left bare for cmd.exe", () => {
		const line = buildCmdExeCommandLine("C:\\tools\\shim.cmd", HOSTILE_ARGS);
		const bare = stripEscapedPairs(line);
		for (const ch of ["&", "|", "<", ">", "%", "!", "(", ")", '"']) {
			expect(bare.includes(ch), `bare ${ch} left in: ${line}`).toBe(false);
		}
		// Every hostile character is present, but only in escaped form.
		expect(line).toContain("a^&b");
		expect(line).toContain("x^|y");
		expect(line).toContain("^^c");
		expect(line).toContain("100^%");
	});

	it("keeps a launcher path with spaces together", () => {
		const line = buildCmdExeCommandLine("C:\\Program Files\\n\\npx.cmd", ["-y"]);
		expect(line.startsWith('^"C:\\Program Files\\n\\npx.cmd^"')).toBe(true);
	});
});

describe("planStdioSpawn", () => {
	const winFiles = new Set([
		"C:\\Program Files\\nodejs\\node.exe",
		"C:\\Program Files\\nodejs\\npx",
		"C:\\Program Files\\nodejs\\npx.cmd",
		"C:\\tools\\server.cmd",
		"C:\\tools\\plain.exe",
	]);
	const base = {
		platform: "win32" as const,
		env: {
			Path: "C:\\Windows\\System32;C:\\Program Files\\nodejs",
			PATHEXT: ".COM;.EXE;.BAT;.CMD",
		},
		comSpec: "C:\\Windows\\System32\\cmd.exe",
		fileExists: (path: string) => winFiles.has(path),
	};

	it("leaves non-Windows launches untouched", () => {
		expect(
			planStdioSpawn("node", ["a&b"], { ...base, platform: "linux" }),
		).toEqual({ file: "node", args: ["a&b"] });
	});

	it("runs a real executable directly with its arguments unmodified", () => {
		const plan = planStdioSpawn("node", ["server.js", "a&b", "100%"], base);
		expect(plan.file).toBe("C:\\Program Files\\nodejs\\node.exe");
		expect(plan.args).toEqual(["server.js", "a&b", "100%"]);
		expect(plan.windowsVerbatimArguments).toBeUndefined();
	});

	it("resolves a bare .cmd launcher through PATH/PATHEXT, ignoring the extensionless sibling", () => {
		const plan = planStdioSpawn("npx", ["-y", "pkg", "a&b"], base);
		expect(plan.file).toBe("C:\\Windows\\System32\\cmd.exe");
		expect(plan.windowsVerbatimArguments).toBe(true);
		expect(plan.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
		const commandLine = plan.args[3];
		expect(commandLine.startsWith('"')).toBe(true);
		expect(commandLine.endsWith('"')).toBe(true);
		expect(commandLine).toContain("npx.cmd");
		expect(commandLine).toContain("a^&b");
	});

	it("strips quotes that were written for the old shell launch", () => {
		const plan = planStdioSpawn('"C:\\Program Files\\nodejs\\node.exe"', [], base);
		expect(plan.file).toBe("C:\\Program Files\\nodejs\\node.exe");
	});

	it("splits a command line that was written as a single string, as literal tokens", () => {
		const plan = planStdioSpawn("npx -y @scope/pkg", ["--flag"], base);
		expect(plan.file).toBe("C:\\Windows\\System32\\cmd.exe");
		const commandLine = plan.args[3];
		expect(commandLine).toContain("@scope/pkg");
		expect(commandLine).toContain("--flag");
	});

	it("passes an unresolvable command straight through so spawn reports ENOENT", () => {
		expect(planStdioSpawn("missing-tool", ["x"], base)).toEqual({
			file: "missing-tool",
			args: ["x"],
		});
	});

	it("never produces a shell option", () => {
		for (const command of ["node", "npx", "missing-tool"]) {
			const plan = planStdioSpawn(command, ["a&b"], base) as unknown as Record<
				string,
				unknown
			>;
			expect("shell" in plan).toBe(false);
		}
	});
});

describe.skipIf(process.platform !== "win32")(
	"real cmd.exe launcher round trip (Windows only)",
	() => {
		const root = mkdtempSync(join(tmpdir(), "windows-launcher-"));
		afterAll(() => rmSync(root, { recursive: true, force: true }));

		it("delivers & | ^ % and quotes literally through a .cmd launcher", () => {
			writeFileSync(
				join(root, "print-args.js"),
				"process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
			);
			writeFileSync(
				join(root, "shim.cmd"),
				`@echo off\r\n"${process.execPath}" "%~dp0print-args.js" %*\r\n`,
			);
			const plan = planStdioSpawn(join(root, "shim.cmd"), HOSTILE_ARGS, {
				env: process.env,
			});
			const result = spawnSync(plan.file, plan.args, {
				encoding: "utf8",
				windowsVerbatimArguments: plan.windowsVerbatimArguments,
			});
			expect(JSON.parse(result.stdout)).toEqual(HOSTILE_ARGS);
		});
	},
);
