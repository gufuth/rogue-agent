import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		include: ["src/**/*.test.ts"],
		exclude: ["src/example.test.ts"],
		// A suite that collects zero tests is a failure, not a pass (wave 13 item 25).
		passWithNoTests: false,
	},
});
