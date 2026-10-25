import type { AgentToolContext } from "@cline/shared";
import { describe, expect, it } from "vitest";
import { createShellExecutor } from "./bash";

const ctx: AgentToolContext = {
	agentId: "trimmed-path-test",
	conversationId: "trimmed-path-test",
	iteration: 1,
};

// Regression: a stale hub daemon launched with a PATH lacking
// WindowsPowerShell\v1.0 made every agent command fail with
// 'Executable not found in $PATH: "powershell"'.
describe.skipIf(process.platform !== "win32")(
	"shell executor with a trimmed Windows PATH",
	() => {
		it("still resolves the default powershell shell", async () => {
			const pathKey =
				Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ??
				"PATH";
			const run = createShellExecutor({
				timeoutMs: 20_000,
				env: { [pathKey]: "C:\definitely-not-a-real-dir" },
			});
			const output = await run("Write-Output 'trimmed-ok'", process.cwd(), ctx);
			expect(output).toContain("trimmed-ok");
		});
	},
);
