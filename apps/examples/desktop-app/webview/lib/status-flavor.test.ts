import { describe, expect, it } from "vitest";
import {
	classifyFlavorCommand,
	FLAVOR_MAX_CHARS,
	FLAVOR_SPACING_MS,
	FLAVORS,
	flavorKeyForToolCall,
	pickFlavor,
} from "./status-flavor";

const ok = [{ query: "x", result: "out", success: true }];
const failed = [
	{ query: "x", result: "", error: "Command exited with code 1", success: false },
];
const call = (command: string, result: unknown) => ({
	toolName: "run_commands",
	input: { commands: [command] },
	result,
});
const read = (path: string, result: unknown = ok) => ({
	toolName: "read_files",
	input: { files: [{ path }] },
	result,
});

describe("exact strings", () => {
	it("keeps Ian's three favourites verbatim", () => {
		expect(`${FLAVORS.history.factual} ${FLAVORS.history.quip}`).toBe(
			"Checking commit history. The past has paperwork.",
		);
		expect(`${FLAVORS.branch.factual} ${FLAVORS.branch.quip}`).toBe(
			"Branch created. Best to keep things compartmentalized.",
		);
		expect(`${FLAVORS.tests.factual} ${FLAVORS.tests.quip}`).toBe(
			"Tests passed. The alibi holds.",
		);
	});
	it("carries the package ids", () => {
		expect(FLAVORS.history.id).toBe("S25-01");
		expect(FLAVORS.branch.id).toBe("S26-01");
		expect(FLAVORS.tests.id).toBe("S29-01");
		expect(FLAVORS.compare.id).toBe("S41-01");
	});
	it("every quip fits one 90-character line", () => {
		for (const flavor of Object.values(FLAVORS)) {
			expect(flavor.quip.length).toBeLessThanOrEqual(FLAVOR_MAX_CHARS);
		}
	});
});

describe("classifyFlavorCommand", () => {
	it.each([
		["git log --oneline -5", "history"],
		["git show HEAD", "history"],
		["git blame src/a.ts", "history"],
		["git switch -c feature/x", "branch"],
		["git checkout -b fix-1 main", "branch"],
		["git branch topic", "branch"],
		["git branch -a", "branches"],
		["git branch --merged", "branches"],
		["git branch --no-merged main", "branches"],
		["git diff", "diff"],
		["git diff --stat", "diff"],
		["git diff HEAD", "diff"],
		["git diff main feature", "compare"],
		["git diff a1b2c3 d4e5f6 -- src", "compare"],
		["bun test", "tests"],
		["npm test", "tests"],
		["pnpm run test", "tests"],
		["npx vitest run", "tests"],
		["pytest -q", "tests"],
		["cargo test", "tests"],
		["go test ./...", "tests"],
		["npx knip", "unused"],
		["ts-prune", "unused"],
		["vulture src", "unused"],
		["rg TODO src", "todo"],
		['rg "TODO|FIXME" src', "todo"],
		["grep -rn FIXME .", "todo"],
		["npm ls", "deps"],
		["bun pm ls", "deps"],
		["cargo tree", "deps"],
		["npm run build", "build"],
		["cargo build", "build"],
		["ls", "recon"],
		["ls -la src", "recon"],
		["tree", "recon"],
	])("%s -> %s", (command, key) =>
		expect(classifyFlavorCommand(command)).toBe(key),
	);

	it.each([
		"git log | head",
		"git log && git status",
		"npm test || true",
		"npm test; echo done",
		"git branch",
		"git branch -d old",
		"git switch main",
		"git status",
		"echo `git log`",
		"git log\nnpm test",
		"rg TODO | wc -l",
		'rg "TODO|$(whoami)"',
		"rg TODO; echo hi",
		"ls; echo hi",
		"ls $(whoami)",
		"cat package.json",
		"",
	])("ignores %j", (command) =>
		expect(classifyFlavorCommand(command)).toBeNull(),
	);
});

describe("flavorKeyForToolCall", () => {
	it("shows inspection flavors while the call runs and after exit 0", () => {
		expect(flavorKeyForToolCall(call("git log -3", undefined))).toBe("history");
		expect(flavorKeyForToolCall(call("git log -3", ok))).toBe("history");
		expect(flavorKeyForToolCall(call("git diff", undefined))).toBe("diff");
		expect(flavorKeyForToolCall(call("git branch -a", ok))).toBe("branches");
	});
	it("drops an inspection flavor when the command failed", () => {
		expect(flavorKeyForToolCall(call("git log -3", failed))).toBeNull();
	});
	it("waits for exit 0 before the branch and test flavors", () => {
		expect(flavorKeyForToolCall(call("git switch -c x", undefined))).toBeNull();
		expect(flavorKeyForToolCall(call("git switch -c x", ok))).toBe("branch");
		expect(flavorKeyForToolCall(call("npm test", undefined))).toBeNull();
		expect(flavorKeyForToolCall(call("npm test", ok))).toBe("tests");
	});
	it("a non-zero exit never yields the tests flavor", () => {
		expect(flavorKeyForToolCall(call("npm test", failed))).toBeNull();
		expect(
			flavorKeyForToolCall({ ...call("npm test", ok), isError: true }),
		).toBeNull();
		expect(
			flavorKeyForToolCall(
				call("npm test", [{ query: "x", result: "", success: true, error: "boom" }]),
			),
		).toBeNull();
	});
	it("maps the repo only as the first call of a run", () => {
		expect(flavorKeyForToolCall(call("ls", ok), true)).toBe("recon");
		expect(flavorKeyForToolCall(call("ls", ok), false)).toBeNull();
	});
	it("build needs exit 0 and a warning in the output", () => {
		const warned = [{ query: "x", result: "warning: unused import", success: true }];
		expect(flavorKeyForToolCall(call("npm run build", warned))).toBe("build");
		expect(flavorKeyForToolCall(call("npm run build", ok))).toBeNull();
		expect(flavorKeyForToolCall(call("npm run build", undefined))).toBeNull();
		const warnedFailed = [
			{ query: "x", result: "warning: x", error: "exit 1", success: false },
		];
		expect(flavorKeyForToolCall(call("npm run build", warnedFailed))).toBeNull();
	});
	it("reads dependency, log and release-note files", () => {
		expect(flavorKeyForToolCall(read("package.json"))).toBe("deps");
		expect(flavorKeyForToolCall(read("requirements.txt"))).toBe("deps");
		expect(flavorKeyForToolCall(read("logs/app.txt"))).toBe("logs");
		expect(flavorKeyForToolCall(read("debug/server.log"))).toBe("logs");
		expect(flavorKeyForToolCall(read("CHANGELOG.md"))).toBe("notes");
		expect(flavorKeyForToolCall(read("RELEASE_NOTES.md"))).toBe("notes");
		expect(flavorKeyForToolCall(read("src/index.ts"))).toBeNull();
	});
	it("a failed read earns nothing, and an edit earns only release notes", () => {
		expect(flavorKeyForToolCall(read("package.json", failed))).toBeNull();
		expect(
			flavorKeyForToolCall({
				toolName: "editor",
				input: { path: "CHANGELOG.md" },
				result: ok,
			}),
		).toBe("notes");
		expect(
			flavorKeyForToolCall({
				toolName: "editor",
				input: { path: "package.json" },
				result: ok,
			}),
		).toBeNull();
	});
	it("ignores multi-command calls and other tools", () => {
		expect(
			flavorKeyForToolCall({
				toolName: "run_commands",
				input: { commands: ["npm test", "git log"] },
				result: ok,
			}),
		).toBeNull();
		expect(
			flavorKeyForToolCall({ ...call("npm test", ok), toolName: "search_web" }),
		).toBeNull();
	});
	it("reads JSON-string input and result", () => {
		expect(
			flavorKeyForToolCall({
				toolName: "run_commands",
				input: JSON.stringify({ commands: ["pytest"] }),
				result: JSON.stringify(ok),
			}),
		).toBe("tests");
	});
});

describe("pickFlavor (once per id, 90 s spacing)", () => {
	const t0 = 1_000_000;
	it("shows the flavor for the last call", () => {
		expect(
			pickFlavor([
				{ key: null, at: t0 },
				{ key: "tests", at: t0 + 1 },
			]),
		).toBe(FLAVORS.tests);
	});
	it("shows each id at most once per run", () => {
		expect(
			pickFlavor([
				{ key: "tests", at: t0 },
				{ key: "tests", at: t0 + FLAVOR_SPACING_MS * 3 },
			]),
		).toBeNull();
	});
	it("keeps two flavors at least 90 s apart", () => {
		expect(
			pickFlavor([
				{ key: "history", at: t0 },
				{ key: "tests", at: t0 + FLAVOR_SPACING_MS - 1 },
			]),
		).toBeNull();
		expect(
			pickFlavor([
				{ key: "history", at: t0 },
				{ key: "tests", at: t0 + FLAVOR_SPACING_MS },
			]),
		).toBe(FLAVORS.tests);
	});
	it("a blocked flavor does not reset the spacing clock", () => {
		expect(
			pickFlavor([
				{ key: "history", at: t0 },
				{ key: "diff", at: t0 + 60_000 },
				{ key: "tests", at: t0 + FLAVOR_SPACING_MS },
			]),
		).toBe(FLAVORS.tests);
	});
	it("returns null for no calls or a plain last call", () => {
		expect(pickFlavor([])).toBeNull();
		expect(
			pickFlavor([
				{ key: "tests", at: t0 },
				{ key: null, at: t0 + 1 },
			]),
		).toBeNull();
	});
});
