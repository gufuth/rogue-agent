import { describe, expect, it } from "vitest";
import {
	expandPercentVariables,
	parseRegistryPathOutput,
	restoreWindowsPath,
} from "./system-path";

describe("system PATH restoration", () => {
	it("parses reg query output", () => {
		const out =
			"\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\a;%USERPROFILE%\\bin\r\n\r\n";
		expect(parseRegistryPathOutput(out)).toBe("C:\\a;%USERPROFILE%\\bin");
		expect(parseRegistryPathOutput("ERROR: not found")).toBeUndefined();
	});

	it("expands percent variables and leaves unknown ones", () => {
		expect(
			expandPercentVariables("%userprofile%\\x;%NOPE%\\y", { USERPROFILE: "C:\\Users\\u" }),
		).toBe("C:\\Users\\u\\x;%NOPE%\\y");
	});

	it("appends Machine and User PATH entries plus PowerShell to a trimmed PATH", async () => {
		const env: Record<string, string | undefined> = {
			SystemRoot: "C:\\Windows",
			USERPROFILE: "C:\\Users\\u",
			Path: "C:\\tools",
		};
		const reads: string[] = [];
		const result = await restoreWindowsPath(env, "win32", async (key) => {
			reads.push(key);
			return key.startsWith("HKCU")
				? "    Path    REG_EXPAND_SZ    %USERPROFILE%\\AppData\\Local\\Programs\\Python\\Python312"
				: "    Path    REG_EXPAND_SZ    C:\\Program Files\\Git\\cmd";
		});
		expect(result.changed).toBe(true);
		const entries = (env.Path ?? "").split(";");
		expect(entries[0]).toBe("C:\\tools");
		expect(entries).toContain("C:\\Program Files\\Git\\cmd");
		expect(entries).toContain("C:\\Users\\u\\AppData\\Local\\Programs\\Python\\Python312");
		expect(entries).toContain("C:\\Windows\\System32\\WindowsPowerShell\\v1.0");
		expect(reads).toHaveLength(2);
	});

	it("still adds the system directories when the registry read fails", async () => {
		const env: Record<string, string | undefined> = { SystemRoot: "C:\\Windows", Path: "C:\\tools" };
		await restoreWindowsPath(env, "win32", async () => "");
		expect(env.Path).toContain("WindowsPowerShell");
	});

	it("does nothing off Windows", async () => {
		const env: Record<string, string | undefined> = { PATH: "/usr/bin" };
		expect(await restoreWindowsPath(env, "linux", async () => "x")).toEqual({ changed: false });
		expect(env.PATH).toBe("/usr/bin");
	});
});
