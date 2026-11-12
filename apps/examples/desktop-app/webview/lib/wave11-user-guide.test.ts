// @vitest-environment node
//
// Wave 11, item 11: USER_GUIDE.md matches the app. The build number is the
// one shown in About, every model the app ships is named in the guide, and the
// guide names no model id the app does not ship.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROGUE_BUILD_NUMBER } from "./build-info";
import { MODEL_PROFILES } from "./model-profiles";

const guide = readFileSync(
	path.resolve(__dirname, "..", "..", "..", "..", "..", "..", "USER_GUIDE.md"),
	"utf8",
);

describe("wave 11, item 11: user guide matches the app", () => {
	it("is written for the build the app shows", () => {
		expect(guide.split("\n")[0]).toContain(`build ${ROGUE_BUILD_NUMBER}`);
	});

	it("names every model the app ships, by display name and OpenRouter id", () => {
		for (const profile of MODEL_PROFILES) {
			expect(guide, profile.displayName).toContain(profile.displayName);
			expect(guide, profile.openRouterModelId).toContain(
				`\`${profile.openRouterModelId}\``,
			);
		}
	});

	it("names no model id the app does not ship", () => {
		const shipped = new Set(MODEL_PROFILES.map((p) => p.openRouterModelId));
		const mentioned = [...guide.matchAll(/`([a-z0-9-]+\/[a-z0-9._-]+)`/gi)].map(
			(m) => m[1],
		);
		// Only OpenRouter-looking ids; paths such as `stage6/SHA256SUMS.txt` are not.
		const modelLike = mentioned.filter((id) =>
			/^(moonshotai|qwen|deepseek|xiaomi|openai|anthropic|google|meta-llama|mistralai)\//.test(
				id,
			),
		);
		for (const id of modelLike) expect(shipped.has(id), id).toBe(true);
	});

	it("covers the promises: updates, background servers, Full access, data, logs, uninstall, not tested", () => {
		for (const phrase of [
			"never updates itself",
			"Background servers",
			"Stop",
			"Full access",
			"Logs",
			"What uninstall removes",
			"Not tested",
		]) {
			expect(guide, phrase).toContain(phrase);
		}
	});
});
