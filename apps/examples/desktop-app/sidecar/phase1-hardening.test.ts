import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { withoutProviderKeys } from "@cline/shared";

describe("Phase 1 hardening invariants", () => {
	test("tauri.windows.conf.json preserves minWidth, minHeight, visible: false, and backgroundColor", () => {
		const raw = readFileSync(
			path.resolve(import.meta.dirname, "../src-tauri/tauri.windows.conf.json"),
			"utf8",
		);
		const parsed = JSON.parse(raw) as {
			app?: { windows?: Array<Record<string, unknown>> };
		};
		const win = parsed.app?.windows?.[0];
		expect(win).toBeDefined();
		expect(win?.minWidth).toBe(720);
		expect(win?.minHeight).toBe(560);
		expect(win?.visible).toBe(false);
		expect(win?.backgroundColor).toBe("#0f1115");
	});

	test("withoutProviderKeys strips ROGUE_OPENROUTER_API_KEY and OPENROUTER_API_KEY while preserving PATH", () => {
		const scrubbed = withoutProviderKeys({
			PATH: "C:\\Windows\\System32",
			OPENROUTER_API_KEY: "sk-or-v1-secret",
			ROGUE_OPENROUTER_API_KEY: "sk-or-v1-secret2",
		});
		expect(scrubbed).toEqual({ PATH: "C:\\Windows\\System32" });
	});

	test("commands.ts uses explorer.exe instead of cmd /c start in openFileInEditor and gates local provider mutations", () => {
		const src = readFileSync(
			path.resolve(import.meta.dirname, "./commands.ts"),
			"utf8",
		);
		const fnMatch = src.match(/export function openFileInEditor[\s\S]*?\n\}/);
		expect(fnMatch?.[0]).toBeTruthy();
		expect(fnMatch?.[0]).toContain("explorer.exe");
		expect(fnMatch?.[0]).not.toContain('"/c", "start"');
		expect(src).not.toContain("import_sessions__upstream_disabled");
		expect(src).toMatch(/start_local_provider[\s\S]*?canApproveTools/);
		expect(src).toMatch(/stop_local_provider[\s\S]*?canApproveTools/);
		expect(src).toMatch(/unload_local_provider[\s\S]*?canApproveTools/);
	});
});
