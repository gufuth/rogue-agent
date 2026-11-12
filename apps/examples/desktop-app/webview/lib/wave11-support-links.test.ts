// @vitest-environment node
//
// Wave 11, item 9: nothing in the app points release, issue or changelog links
// at the upstream Cline project's pages. There is no public place of our own,
// so the links are gone rather than pointing at someone else's project.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as changelog from "./changelog";

const webviewRoot = path.resolve(__dirname, "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		if (name === "node_modules" || name === ".next" || name === "out") continue;
		const full = path.join(dir, name);
		if (statSync(full).isDirectory()) sourceFiles(full, out);
		else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(full);
	}
	return out;
}

describe("wave 11, item 9: support links", () => {
	it("the changelog module exports no release, issues or repository link", () => {
		const names = Object.keys(changelog);
		expect(names).not.toContain("releaseUrl");
		expect(names).not.toContain("ISSUES_URL");
		expect(names).not.toContain("CHANGELOG_URL_ON_GITHUB");
	});

	it("no screen source points at github.com/cline/cline", () => {
		const offenders = sourceFiles(webviewRoot).filter((file) =>
			/github\.com\/cline\/cline\/(issues|releases|blob)|cline\/cline\/issues/.test(
				readFileSync(file, "utf8"),
			),
		);
		expect(offenders).toEqual([]);
	});
});
