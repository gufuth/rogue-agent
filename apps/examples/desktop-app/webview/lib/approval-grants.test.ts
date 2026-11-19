// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
	addGrant,
	clearChatGrants,
	grantKey,
	grantLabel,
	hasGrant,
	listAlwaysGrants,
	revokeAlwaysGrant,
} from "./approval-grants";

beforeEach(() => {
	window.localStorage.clear();
	clearChatGrants("s1");
});

describe("grantKey", () => {
	it("keys a plain command by the programs it runs", () => {
		expect(grantKey("run_commands", { commands: ["git status", "npm test"] })).toBe(
			"run_commands:git,npm",
		);
	});
	it("never grants deleting, moving, downloads or nested shells", () => {
		const risky = [
			"rm -r somewhere",
			"Remove-Item a",
			"mv a b",
			"curl http://x",
			"powershell -c x",
			"cmd /c dir",
			"git push",
			"git reset --hard",
			"npm i; del x",
		];
		for (const c of risky) {
			expect(grantKey("run_commands", { commands: [c] }), c).toBeNull();
		}
	});
	it("never grants encoded or piped-to-shell commands", () => {
		expect(grantKey("run_commands", { commands: ["x -EncodedCommand abc"] })).toBeNull();
		expect(grantKey("run_commands", { commands: ["echo a | iex"] })).toBeNull();
	});
	it("never grants script code it cannot read", () => {
		expect(grantKey("run_commands", { commands: ["$x = 1"] })).toBeNull();
	});
	it("grants ordinary edit tools by name but never the memory or delete tools", () => {
		expect(grantKey("write_file", {})).toBe("write_file");
		expect(grantKey("remember", {})).toBeNull();
		expect(grantKey("delete_file", {})).toBeNull();
	});
});

describe("grants", () => {
	it("a chat grant lasts for that chat only", () => {
		addGrant("chat", "s1", "write_file");
		expect(hasGrant("s1", "write_file")).toBe(true);
		expect(hasGrant("s2", "write_file")).toBe(false);
		clearChatGrants("s1");
		expect(hasGrant("s1", "write_file")).toBe(false);
	});
	it("an always grant is stored, listed and can be revoked", () => {
		addGrant("always", "s1", "run_commands:git");
		expect(hasGrant("other", "run_commands:git")).toBe(true);
		expect(listAlwaysGrants().map((g) => g.key)).toEqual(["run_commands:git"]);
		revokeAlwaysGrant("run_commands:git");
		expect(hasGrant("other", "run_commands:git")).toBe(false);
	});
	it("labels read as plain words", () => {
		expect(grantLabel("run_commands:git,npm")).toBe("git and npm commands");
		expect(grantLabel("write_file")).toBe("write file steps");
	});
});
