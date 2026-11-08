import { describe, expect, it } from "vitest";
import { assertNoCmdQuoteHazard, getShellInvocation } from "./shell";

// cline/cline#14864: `cmd /c "rmdir /s /q \"X\""` under Windows PowerShell 5.1
// gives rmdir a stray `\` (the drive root) as a second target.
const hazard = 'cmd /c "rmdir /s /q \\"G:\\work\\code\\""';

describe("cmd quote hazard guard", () => {
	it("refuses the drive-root pattern under Windows PowerShell", () => {
		expect(() => assertNoCmdQuoteHazard(hazard, "powershell.exe")).toThrow(
			/Nothing was run/,
		);
		expect(() => getShellInvocation("powershell", hazard)).toThrow(
			/drive root/,
		);
		expect(() =>
			assertNoCmdQuoteHazard(
				'cmd.exe /d /c "del /q \\"C:\\a b\\x.txt\\""',
				"powershell",
			),
		).toThrow();
	});

	it("leaves PowerShell 7 alone, it rejects the pattern itself", () => {
		expect(() => assertNoCmdQuoteHazard(hazard, "pwsh.exe")).not.toThrow();
	});

	it("allows ordinary cmd and PowerShell commands", () => {
		for (const ok of [
			'cmd /c "dir /b"',
			'cmd /c dir "C:\\a b"',
			'Remove-Item -LiteralPath "C:\\x" -Recurse',
			'echo "a \\"quoted\\" word"',
			'git commit -m "msg"',
		]) {
			expect(() => assertNoCmdQuoteHazard(ok, "powershell.exe"), ok).not.toThrow();
		}
	});
});
