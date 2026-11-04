import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decideCommandFloor } from "./command-approval-floor";
import { judgeRecursiveDeletes, splitSteps } from "./delete-targets";

let base: string;
let home: string;
let project: string;
const env = {
	SystemRoot: "C:\\Windows",
	ProgramFiles: "C:\\Program Files",
} as NodeJS.ProcessEnv;

beforeAll(() => {
	base = mkdtempSync(join(tmpdir(), "rogue-del-"));
	home = join(base, "Users", "me");
	project = join(home, "code", "proj");
	mkdirSync(project, { recursive: true });
	mkdirSync(join(home, "Documents"), { recursive: true });
	mkdirSync(join(project, "build"), { recursive: true });
	writeFileSync(join(project, "build", "a.txt"), "x");
	env.USERPROFILE = home;
	env.HOME = home;
	env.PROJ = project;
});

afterAll(() => {
	// Remove links first so the cleanup never follows one.
	for (const name of ["linkroot", "linkhome", "linkout"]) {
		try {
			rmSync(join(project, name), { force: true });
		} catch {}
	}
	rmSync(base, { recursive: true, force: true });
});

const judge = (command: string, cwd = project) =>
	judgeRecursiveDeletes(command, { cwd, env, home });

describe("splitSteps", () => {
	it("splits on separators outside quotes and strips quotes", () => {
		expect(splitSteps('cd "a b" && rm -rf x; ls | wc')).toEqual([
			["cd", "a b"],
			["rm", "-rf", "x"],
			["ls"],
			["wc"],
		]);
	});
});

describe("recursive deletes that stay inside the project", () => {
	it("leaves ordinary cleanup alone", () => {
		expect(judge("rm -rf build")).toBeUndefined();
		expect(judge("rm -rf ./build ./dist")).toBeUndefined();
		expect(judge("rm -rf build/*")).toBeUndefined();
		expect(judge("Remove-Item -Recurse -Force build")).toBeUndefined();
		expect(judge("npm test")).toBeUndefined();
		expect(judge("rm file.txt")).toBeUndefined();
	});
});

describe("recursive deletes that land somewhere they must not", () => {
	it("blocks a drive root, your home, and the folder above it", () => {
		expect(judge("rm -rf /")?.kind).toBe("block");
		expect(judge(`rm -rf ${home}`)?.kind).toBe("block");
		expect(judge(`rm -rf "${home}/*"`)?.kind).toBe("block");
		expect(judge("rm -rf ~")?.kind).toBe("block");
		expect(judge("rm -rf $HOME/*")?.kind).toBe("block");
		expect(judge("rm -rf ../../..")?.kind).toBe("block");
		expect(judge("Remove-Item -Recurse -Force $env:USERPROFILE")?.kind).toBe(
			"block",
		);
	});

	it("follows cd before judging a relative target", () => {
		expect(judge(`cd ${home} && rm -rf .`)?.kind).toBe("block");
		expect(judge(`cd ${home}; rm -rf *`)?.kind).toBe("block");
		expect(judge(`Set-Location ${home}; Remove-Item * -Recurse`)?.kind).toBe(
			"block",
		);
	});

	it("blocks a mirror copy that would empty a folder", () => {
		expect(judge(`robocopy empty ${home} /MIR`)?.kind).toBe("block");
	});

	it("asks for the big personal folders and the project itself", () => {
		expect(judge(`rm -rf ${home}/Documents`)?.kind).toBe("ask");
		expect(judge("rm -rf .")?.kind).toBe("ask");
		expect(judge("rm -rf ..")?.kind).toBe("ask");
	});

	it("asks when the target cannot be worked out", () => {
		expect(judge("rm -rf $UNSET_DIR/*")?.kind).toBe("ask");
		expect(judge("rm -rf $(pwd)/..")?.kind).toBe("ask");
		expect(judge("cd $SOMEWHERE && rm -rf .")?.kind).toBe("ask");
	});

	it("fills in variables that are set", () => {
		expect(judge("rm -rf $PROJ/build")).toBeUndefined();
	});
});

describe("links and junctions", () => {
	const tryLink = (target: string, name: string): boolean => {
		try {
			symlinkSync(target, join(project, name), "junction");
			return true;
		} catch {
			return false;
		}
	};

	it("blocks a link that leads to your home folder", () => {
		if (!tryLink(home, "linkhome")) return;
		const verdict = judge("rm -rf linkhome");
		expect(verdict?.kind).toBe("block");
		expect(verdict?.reason).toContain("link");
	});

	it("asks for a link that leads outside the project", () => {
		const outside = join(base, "Users", "me", "code", "other");
		mkdirSync(outside, { recursive: true });
		if (!tryLink(outside, "linkout")) return;
		const verdict = judge("rm -rf linkout");
		expect(verdict?.kind).toBe("ask");
		expect(verdict?.reason).toContain("outside the project");
	});
});

describe("decideCommandFloor with a working folder", () => {
	it("blocks a hidden wipe even in full access mode", () => {
		const decision = decideCommandFloor(
			[`cd ${homedir()} && rm -rf .`],
			true,
			project,
		);
		expect(decision.kind).toBe("block");
	});

	it("does not change anything when no working folder is given", () => {
		expect(decideCommandFloor(["rm -rf build"], true).kind).toBe("default");
	});

	it("still allows the exact read-only commands", () => {
		expect(decideCommandFloor(["git status"], false, project).kind).toBe("allow");
		expect(decideCommandFloor(["git status -sb"], false, project).kind).toBe(
			"allow",
		);
	});
});
