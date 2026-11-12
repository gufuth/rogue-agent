import { describe, expect, it } from "vitest";
import { singleCommand } from "./step-status";
import {
	classifyFlavorCommand,
	earnedLineForToolCall,
	editsTestFile,
	FLAVOR_MAX_CHARS,
	FLAVORS,
	flavorFits,
	succeeded,
	TESTS_FINISHED_FACT,
	targetPaths,
	testsRanEvidence,
} from "./status-flavor";

const ok = [{ query: "x", result: "out", success: true }];
const passed = (output: string) => [{ query: "x", result: output, success: true }];
const failed = [
	{ query: "x", result: "", error: "Command exited with code 1", success: false },
];
const call = (command: string, result: unknown) => ({
	toolName: "run_commands",
	input: { commands: [command] },
	result,
});
const read = (path: string, result: unknown = undefined) => ({
	toolName: "read_files",
	input: { files: [{ path }] },
	result,
});
const edit = (path: string, result: unknown = { query: `edit:${path}`, result: "ok", success: true }) => ({
	toolName: "editor",
	input: { path, new_text: "x" },
	result,
});
const keyOf = (value: ReturnType<typeof earnedLineForToolCall>) => value?.key ?? null;

describe("exact strings", () => {
	it("keeps Ian's three favourites verbatim", () => {
		expect(`${FLAVORS.history.factual} ${FLAVORS.history.quip}`).toBe(
			"Checking the saved history. The past has paperwork.",
		);
		expect(`${FLAVORS.branch.factual} ${FLAVORS.branch.quip}`).toBe(
			"Made a separate copy to work in. Best to keep things compartmentalized.",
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
		expect(FLAVORS.done.id).toBe("S09-04");
	});
	it("the Done line gives the user the last word, no victory lap", () => {
		expect(FLAVORS.done.quip).toBe("You have the last word.");
	});
	it("cuts S28, S30, S38 and S40", () => {
		const ids = Object.values(FLAVORS).map((flavor) => flavor.id);
		for (const cut of ["S28", "S30", "S38", "S40"]) {
			expect(ids.some((id) => id.startsWith(cut))).toBe(false);
		}
	});
	it("every quip fits one 90-character line", () => {
		for (const flavor of Object.values(FLAVORS)) {
			expect(flavor.quip.length).toBeLessThanOrEqual(FLAVOR_MAX_CHARS);
			expect(flavorFits(flavor)).toBe(true);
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
		["git diff", "diff"],
		["git diff --stat", "diff"],
		["git diff --staged", "diff"],
		["git diff --cached", "diff"],
		["git diff HEAD", "diff"],
		["git diff -- src/a.ts", "diff"],
		["git diff HEAD -- a.ts b.ts", "diff"],
		["git diff main feature", "compare"],
		["git diff a1b2c3 d4e5f6 -- src", "compare"],
		["git diff main..feature", "compare"],
		["git diff main...feature", "compare"],
		["git diff v1.2..v1.3", "compare"],
		["git diff --no-index a.txt b.txt", "compare"],
		["bun test", "tests"],
		["npm test", "tests"],
		["pnpm run test", "tests"],
		["npx vitest run", "tests"],
		["jest -w 4", "tests"],
		["pytest -q", "tests"],
		["cargo test", "tests"],
		["go test ./...", "tests"],
		["npx knip", "unused"],
		["ts-prune", "unused"],
		["vulture src", "unused"],
		["rg TODO src", "todo"],
		['rg "TODO|FIXME" src', "todo"],
		["rg 'FIXME|HACK'", "todo"],
		["grep -rn FIXME .", "todo"],
		["rg\tTODO\tsrc", "todo"],
		["npm ls", "deps"],
		["npm ls --depth=0", "deps"],
		["bun pm ls", "deps"],
		["pip list", "deps"],
		["tree", "recon"],
		["tree -L 2 src", "recon"],
		["find . -type d", "recon"],
		["find src -maxdepth 2 -type d", "recon"],
	])("%s -> %s", (command, key) =>
		expect(classifyFlavorCommand(command)).toBe(key),
	);

	it.each([
		// compound / multi-line
		"git log | head",
		"git log && git status",
		"npm test || true",
		"npm test; echo done",
		"echo `git log`",
		"git log\nnpm test",
		"rg TODO | wc -l",
		'rg "TODO|$(whoami)"',
		"rg TODO; echo hi",
		// TODO: newline, carriage return, unquoted bar, unbalanced quote, --pre
		"rg TODO\nrm -rf build",
		"rg TODO\rrm -rf build",
		"rg TODO|FIXME src",
		'rg "TODO|FIXME\' src',
		"rg TODO --pre ./x",
		"rg --pre ./x TODO",
		// branch / branches (S40 cut)
		"git branch",
		"git branch -d old",
		"git branch -a",
		"git branch --merged",
		"git switch main",
		"git status",
		"git log --output=x.txt",
		// diff ambiguity: one ref that is not HEAD
		"git diff main",
		"git diff main -- src",
		"git diff HEAD~1",
		"git diff --output=x.patch",
		"git diff --no-index a.txt",
		// tests that exit 0 without running a test
		"jest --listTests",
		"npx jest --clearCache",
		"jest --showConfig",
		"jest --passWithNoTests",
		"vitest run --passWithNoTests",
		"npx vitest list",
		"vitest bench",
		"vitest --version",
		"pytest --co",
		"pytest --collect-only",
		"pytest --version",
		"pytest --fixtures",
		"cargo test --no-run",
		"cargo test -- --list",
		"go test -list .",
		"go test -c ./pkg",
		"npm test --if-present",
		"npm test -- --watch",
		"jest --watchAll",
		// S36 narrowed, S38 cut, S24 narrowed
		"pnpm ls",
		"yarn list",
		"cargo tree",
		"pip freeze",
		"npm run build -- --max-warnings=0",
		"cargo build --release | tail",
		"ls",
		"ls -la src",
		"dir",
		"find . -type d -exec rm -rf {} +",
		"find . -type d -delete",
		"find . -name x",
		"cat package.json",
		"",
	])("ignores %j", (command) =>
		expect(classifyFlavorCommand(command)).toBeNull(),
	);
});

describe("singleCommand with structured args", () => {
	it("joins argv so flags are seen", () => {
		expect(
			singleCommand({ commands: [{ command: "pytest", args: ["--co"] }] }),
		).toBe("pytest --co");
		expect(
			earnedLineForToolCall({
				toolName: "run_commands",
				input: { commands: [{ command: "pytest", args: ["--co"] }] },
				result: passed("5 passed"),
			}),
		).toBeNull();
	});
	it("refuses args that are not one plain token", () => {
		expect(
			singleCommand({ commands: [{ command: "rg", args: ["TODO", "a b"] }] }),
		).toBeNull();
	});
});

describe("testsRanEvidence", () => {
	it.each([
		"Tests:       5 passed, 5 total",
		" Test Files  3 passed (3)\n      Tests  12 passed (12)",
		"==== 4 passed in 0.12s ====",
		"test result: ok. 7 passed; 0 failed; 0 ignored",
		"ok  \tgithub.com/x/y\t0.012s",
		" 9 pass\n 0 fail",
		"\u001b[32m3 passing\u001b[0m",
	])("accepts %j", (output) => expect(testsRanEvidence(output)).toBe(true));

	it.each([
		"",
		"No tests found, exiting with code 0",
		"0 passed",
		"ok  \tgithub.com/x/y\t0.01s [no tests to run]",
		"?   \tgithub.com/x/y\t[no test files]",
		"test result: ok. 0 passed; 0 failed",
		"Tests: 2 failed, 3 passed, 5 total",
		"> echo done\ndone",
	])("rejects %j", (output) => expect(testsRanEvidence(output)).toBe(false));
});

describe("earnedLineForToolCall", () => {
	it("shows inspection lines only while the call runs", () => {
		expect(keyOf(earnedLineForToolCall(call("git log -3", undefined)))).toBe("history");
		expect(earnedLineForToolCall(call("git log -3", undefined))?.phase).toBe("inspection");
		expect(earnedLineForToolCall(call("git log -3", ok))).toBeNull();
		expect(keyOf(earnedLineForToolCall(call("git diff", null)))).toBe("diff");
		expect(earnedLineForToolCall(call("git diff", ok))).toBeNull();
		expect(earnedLineForToolCall(call("git log -3", failed))).toBeNull();
	});
	it("waits for exit 0 before the branch line", () => {
		expect(earnedLineForToolCall(call("git switch -c x", undefined))).toBeNull();
		expect(keyOf(earnedLineForToolCall(call("git switch -c x", ok)))).toBe("branch");
		expect(earnedLineForToolCall(call("git switch -c x", failed))).toBeNull();
	});
	it("S29: the quip needs proof a test ran", () => {
		const proven = earnedLineForToolCall(call("npm test", passed("Tests: 5 passed, 5 total")));
		expect(proven).toMatchObject({
			key: "tests",
			factual: "Tests passed.",
			quip: "The alibi holds.",
			phase: "result",
		});
		const unproven = earnedLineForToolCall(call("npm test", ok));
		expect(unproven).toMatchObject({ factual: TESTS_FINISHED_FACT, quip: null });
		expect(TESTS_FINISHED_FACT).toBe("Tests finished, no failures reported.");
		expect(earnedLineForToolCall(call("go test ./...", passed("ok  \tpkg\t0.01s [no tests to run]")))?.quip).toBeNull();
		expect(earnedLineForToolCall(call("npm test", undefined))).toBeNull();
	});
	it("S29: no quip once a test file was edited this session", () => {
		const line = earnedLineForToolCall(call("npm test", passed("3 passed")), {
			testFilesEdited: true,
		});
		expect(line?.factual).toBe("Tests passed.");
		expect(line?.quip).toBeNull();
	});
	it("a non-zero exit or an error never yields the tests line", () => {
		expect(earnedLineForToolCall(call("npm test", failed))).toBeNull();
		expect(
			earnedLineForToolCall({ ...call("npm test", passed("3 passed")), isError: true }),
		).toBeNull();
		expect(
			earnedLineForToolCall(
				call("npm test", [{ query: "x", result: "3 passed", success: true, error: "boom" }]),
			),
		).toBeNull();
	});
	it("S38 is cut: a build with warnings earns nothing", () => {
		const warned = passed("warning: unused import\n2 warnings");
		expect(earnedLineForToolCall(call("npm run build", warned))).toBeNull();
		expect(earnedLineForToolCall(call("npm run build -- --max-warnings=0", ok))).toBeNull();
	});
	it("S24 maps the codebase only in the first run of a new workspace", () => {
		expect(keyOf(earnedLineForToolCall(call("tree -L 2", undefined), { firstRunInWorkspace: true }))).toBe("recon");
		expect(earnedLineForToolCall(call("tree -L 2", undefined))).toBeNull();
		expect(earnedLineForToolCall(call("ls", undefined), { firstRunInWorkspace: true })).toBeNull();
	});
	it("S36 never fires on reading package.json", () => {
		expect(earnedLineForToolCall(read("package.json"))).toBeNull();
		expect(earnedLineForToolCall(read("package-lock.json"))).toBeNull();
		expect(keyOf(earnedLineForToolCall(call("npm ls", undefined)))).toBe("deps");
	});
	it("reads a log only while the read runs, and only real log paths", () => {
		expect(keyOf(earnedLineForToolCall(read("logs/app.txt")))).toBe("logs");
		expect(keyOf(earnedLineForToolCall(read("debug/server.log")))).toBe("logs");
		expect(earnedLineForToolCall(read("debug/server.log", ok))).toBeNull();
		expect(earnedLineForToolCall(read("src/log/format.ts"))).toBeNull();
		expect(earnedLineForToolCall(read("src/logs.ts"))).toBeNull();
	});
	it("ignores exclude globs and other non-path keys", () => {
		expect(
			earnedLineForToolCall({
				toolName: "read_files",
				input: { paths: ["src/a.ts"], exclude: ["**/*.log"] },
				result: undefined,
			}),
		).toBeNull();
		expect(
			targetPaths("editor", { path: "a.ts", file_text: "logs/x.log", new_text: "CHANGELOG" }),
		).toEqual(["a.ts"]);
	});
	it("secret files never earn a line", () => {
		expect(earnedLineForToolCall(read(".env.local"))).toBeNull();
		expect(
			earnedLineForToolCall({
				toolName: "read_files",
				input: { paths: ["logs/app.log", ".npmrc"] },
				result: undefined,
			}),
		).toBeNull();
		expect(earnedLineForToolCall(read("certs/key.pem"))).toBeNull();
	});
	it("S39 only on a successful write to the release notes", () => {
		expect(earnedLineForToolCall(read("CHANGELOG.md"))).toBeNull();
		expect(earnedLineForToolCall(read("RELEASE_NOTES.md", ok))).toBeNull();
		expect(keyOf(earnedLineForToolCall(edit("CHANGELOG.md")))).toBe("notes");
		expect(earnedLineForToolCall(edit("package.json"))).toBeNull();
		// pending, denied (string), failed
		expect(earnedLineForToolCall(edit("CHANGELOG.md", null))).toBeNull();
		expect(earnedLineForToolCall(edit("CHANGELOG.md", "User rejected"))).toBeNull();
		expect(earnedLineForToolCall(edit("CHANGELOG.md", "Patch failed to apply"))).toBeNull();
		expect(
			earnedLineForToolCall(
				edit("CHANGELOG.md", { query: "edit", result: "", error: "boom", success: false }),
			),
		).toBeNull();
		expect(
			earnedLineForToolCall({
				toolName: "editor",
				input: { command: "view", path: "CHANGELOG.md" },
				result: { success: true },
			}),
		).toBeNull();
	});
	it("S39 reads apply_patch headers", () => {
		const patch = "*** Begin Patch\n*** Update File: docs/CHANGELOG.md\n@@\n+x\n*** End Patch";
		expect(
			keyOf(
				earnedLineForToolCall({
					toolName: "apply_patch",
					input: { input: patch },
					result: { query: "apply_patch", result: "Done", success: true },
				}),
			),
		).toBe("notes");
		expect(
			earnedLineForToolCall({
				toolName: "apply_patch",
				input: { input: patch },
				result: null,
			}),
		).toBeNull();
	});
	it("ignores multi-command calls and other tools", () => {
		expect(
			earnedLineForToolCall({
				toolName: "run_commands",
				input: { commands: ["npm test", "git log"] },
				result: ok,
			}),
		).toBeNull();
		expect(
			earnedLineForToolCall({ ...call("npm test", ok), toolName: "search_web" }),
		).toBeNull();
	});
	it("reads JSON-string input and result", () => {
		expect(
			earnedLineForToolCall({
				toolName: "run_commands",
				input: JSON.stringify({ commands: ["pytest"] }),
				result: JSON.stringify(passed("2 passed in 0.1s")),
			})?.quip,
		).toBe("The alibi holds.");
	});
});

describe("succeeded", () => {
	it("needs a present result where every record succeeded", () => {
		expect(succeeded(undefined)).toBe(false);
		expect(succeeded(null)).toBe(false);
		expect(succeeded("ok")).toBe(false);
		expect(succeeded("ENOENT: no such file")).toBe(false);
		expect(succeeded([])).toBe(false);
		expect(succeeded(ok)).toBe(true);
		expect(succeeded([...ok, ...failed])).toBe(false);
	});
});

describe("editsTestFile", () => {
	it.each([
		"src/a.test.ts",
		"src/a.spec.tsx",
		"pkg/a_test.go",
		"tests/test_api.py",
		"src/__tests__/x.ts",
	])("%s is a test file", (path) =>
		expect(editsTestFile({ toolName: "editor", input: { path } })).toBe(true),
	);
	it("ignores reads and ordinary files", () => {
		expect(editsTestFile({ toolName: "read_files", input: { paths: ["a.test.ts"] } })).toBe(false);
		expect(editsTestFile({ toolName: "editor", input: { path: "src/latest.ts" } })).toBe(false);
	});
});
