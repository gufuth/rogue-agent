import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@": fileURLToPath(new URL("./webview", import.meta.url)),
		},
	},
	test: {
		environment: "node",
		// These four files use bun:test and run through `bun test` (see the
		// test:* scripts in package.json); vitest cannot load them.
		exclude: [
			...configDefaults.exclude,
			"scripts/desktop-startup.test.ts",
			"scripts/dmg-background.test.ts",
			"scripts/generate-update-manifest.test.ts",
			"scripts/windows-installer.test.ts",
		],
		setupFiles: ["./webview/lib/test-setup.ts"],
		// First test in a file pays the @cline/core → llms module-graph import
		// cost, which sits near the 5s default under CI contention.
		testTimeout: 20_000,
	},
});
