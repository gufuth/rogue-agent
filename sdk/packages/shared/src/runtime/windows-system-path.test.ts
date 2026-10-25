import { describe, expect, it } from "vitest";
import {
	appendMissingPathEntries,
	ensureWindowsSystemPath,
	windowsSystemPathEntries,
	withWindowsSystemPath,
} from "./windows-system-path";

const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0";

describe("windows system PATH", () => {
	it("adds System32 and the PowerShell directory when PATH lacks them", () => {
		const env = { SystemRoot: "C:\\Windows", Path: "C:\\tools" };
		const next = withWindowsSystemPath(env, "win32");
		expect(next.Path?.split(";")).toContain(PS);
		expect(next.Path?.startsWith("C:\\tools;")).toBe(true);
		expect(env.Path).toBe("C:\\tools");
	});

	it("matches existing entries case-insensitively and ignores trailing slashes", () => {
		const env = {
			SystemRoot: "C:\\Windows",
			PATH: `c:\\windows\\system32\\windowspowershell\\v1.0\\;C:\\WINDOWS\\SYSTEM32;C:\\Windows;C:\\Windows\\System32\\Wbem`,
		};
		expect(withWindowsSystemPath(env, "win32")).toBe(env);
	});

	it("builds PATH from scratch when it is missing", () => {
		const next = withWindowsSystemPath({ SystemRoot: "D:\\WIN" }, "win32");
		expect(next.PATH).toBe(windowsSystemPathEntries({ SystemRoot: "D:\\WIN" }).join(";"));
	});

	it("never changes PATH off Windows", () => {
		const env = { PATH: "/usr/bin" };
		expect(withWindowsSystemPath(env, "linux")).toBe(env);
		expect(ensureWindowsSystemPath(env, "linux")).toBe(false);
	});

	it("mutates the process-style env in place and reports the change", () => {
		const env: Record<string, string | undefined> = {
			SystemRoot: "C:\\Windows",
			Path: "C:\\tools",
		};
		expect(ensureWindowsSystemPath(env, "win32")).toBe(true);
		expect(env.Path).toContain(PS);
		expect(Object.keys(env).filter((k) => k.toUpperCase() === "PATH")).toEqual(["Path"]);
		expect(ensureWindowsSystemPath(env, "win32")).toBe(false);
	});

	it("appends arbitrary missing entries without reordering or removing", () => {
		const next = appendMissingPathEntries({ PATH: "a;b" }, ["B", "c"], "win32");
		expect(next.PATH).toBe("a;b;c");
	});
});
