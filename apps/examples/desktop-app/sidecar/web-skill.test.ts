import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	createUserInstructionConfigService,
	loadAgentPluginPackages,
} from "@cline/core";
import { describe, expect, it } from "vitest";
import {
	resolveBundledWebPluginRoot,
	WEB_PLUGIN_NAME,
	WEB_SKILL_ID,
	WEB_SKILL_NAME,
	WEB_SKILL_POINTER,
	webAgentPluginPaths,
	withWebSkillPointer,
} from "./web-skill";

const APP_ROOT = resolve(__dirname, "..");
const WEB_ROOT = join(APP_ROOT, "bundled-plugins", WEB_PLUGIN_NAME);
const SKILL_ROOT = join(WEB_ROOT, "skills", WEB_SKILL_NAME);
const SCRIPTS = join(SKILL_ROOT, "scripts");
const EXAMPLE = join(SKILL_ROOT, "examples", "copy-as-markdown");

function tempDir(label: string): string {
	return mkdtempSync(join(tmpdir(), `rogue-web-${label}-`));
}

function findBrowser(): string | undefined {
	return [
		process.env.ROGUE_BROWSER_PATH,
		"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	].find((path) => path && existsSync(path));
}

const onWindows = process.platform === "win32";
const canRunBrowser = onWindows && findBrowser() !== undefined;

function runScript(
	script: string,
	args: string[],
): { status: number | null; json: Record<string, unknown> } {
	const result = spawnSync(
		"powershell.exe",
		[
			"-NoProfile",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			join(SCRIPTS, script),
			...args,
		],
		{ encoding: "utf8", timeout: 150_000, windowsHide: true },
	);
	const out = result.stdout.trim();
	let json: Record<string, unknown> = {};
	try {
		json = JSON.parse(out.slice(out.indexOf("{")));
	} catch {
		throw new Error(`No JSON from ${script}: ${out}\n${result.stderr}`);
	}
	return { status: result.status, json };
}

function rules(json: Record<string, unknown>): string[] {
	return ((json.errors as Array<{ rule: string }>) ?? []).map((e) => e.rule);
}

describe("bundled web plugin wiring", () => {
	it("is found from the app folder and given only to local sessions", () => {
		expect(resolveBundledWebPluginRoot({ cwd: APP_ROOT })).toBe(WEB_ROOT);
		expect(webAgentPluginPaths(false, WEB_ROOT)).toEqual([WEB_ROOT]);
		expect(webAgentPluginPaths(true, WEB_ROOT)).toEqual([]);
		expect(webAgentPluginPaths(false, "")).toEqual([]);
	});

	it("is found next to an installed app, not only in the source tree", () => {
		const install = tempDir("install");
		const pluginDir = join(install, "bin", "bundled-plugins", WEB_PLUGIN_NAME);
		mkdirSync(pluginDir, { recursive: true });
		copyFileSync(join(WEB_ROOT, "plugin.json"), join(pluginDir, "plugin.json"));
		expect(
			resolveBundledWebPluginRoot({
				execPath: join(install, "Rogue Agent.exe"),
				cwd: tempDir("elsewhere"),
			}),
		).toBe(pluginDir);
	});

	it("is copied into the app by the desktop build", () => {
		const build = readFileSync(
			join(APP_ROOT, "scripts", "build-desktop-runtime.ts"),
			"utf8",
		);
		expect(build).toContain(
			'cpSync("bundled-plugins/rogue-web", `${BIN_DIR}/bundled-plugins/rogue-web`',
		);
		const tauri = readFileSync(join(APP_ROOT, "src-tauri", "tauri.conf.json"), "utf8");
		expect(tauri).toContain("bin/bundled-plugins/**/*");
	});

	it("adds the pointer line only when the plugin is loaded", () => {
		expect(withWebSkillPointer(undefined, false, WEB_ROOT)).toBe(WEB_SKILL_POINTER);
		const joined = withWebSkillPointer("Use tabs.", false, WEB_ROOT) ?? "";
		expect(joined.startsWith(WEB_SKILL_POINTER)).toBe(true);
		expect(joined.endsWith("Use tabs.")).toBe(true);
		expect(withWebSkillPointer("Use tabs.", true, WEB_ROOT)).toBe("Use tabs.");
		expect(withWebSkillPointer(undefined, true, WEB_ROOT)).toBeUndefined();
		expect(withWebSkillPointer(undefined, false, "")).toBeUndefined();
		expect(WEB_SKILL_POINTER).toContain(`"${WEB_SKILL_NAME}"`);
		expect(WEB_SKILL_POINTER).not.toContain(WEB_SKILL_ID);
		expect(WEB_SKILL_POINTER.length).toBeLessThan(400);
	});

	it("is wired into local session config and rules in chat-session", () => {
		const source = readFileSync(join(APP_ROOT, "sidecar", "chat-session.ts"), "utf8");
		expect(source).toContain("...webAgentPluginPaths(isRemote)");
		expect(source).toContain(
			"withWebSkillPointer(inlineRules, isRemoteEnvironment(config))",
		);
	});

	it("uses the user's own copy when one exists, otherwise the bundled one", async () => {
		const report = await loadAgentPluginPackages({
			pluginPaths: [WEB_ROOT],
			cwd: APP_ROOT,
			pluginDataRoot: tempDir("web-data"),
		});
		const pluginSkills = report.plugins.flatMap((entry) => entry.skills);

		async function run(userDirs: string[]): Promise<string> {
			const service = createUserInstructionConfigService({
				skills: { directories: userDirs, agentPluginSkills: pluginSkills },
				rules: { directories: [] },
				workflows: { directories: [] },
			});
			await service.start();
			try {
				const execute = service.createSkillsExecutor?.();
				if (!execute) throw new Error("no skills executor");
				return String(await execute(WEB_SKILL_NAME, undefined, {} as never));
			} finally {
				service.stop();
			}
		}

		const bundled = await run([tempDir("no-user-skills")]);
		expect(bundled).toContain("Pick the vehicle");

		const userSkills = tempDir("user-skills");
		mkdirSync(join(userSkills, WEB_SKILL_NAME), { recursive: true });
		writeFileSync(
			join(userSkills, WEB_SKILL_NAME, "SKILL.md"),
			`---\nname: ${WEB_SKILL_NAME}\ndescription: My edited copy\n---\nUSER EDITED COPY`,
		);
		const edited = await run([userSkills]);
		expect(edited).toContain("USER EDITED COPY");
		expect(edited).not.toContain("Pick the vehicle");
	});
});

describe("userscripts-extensions skill content", () => {
	it("loads one valid skill through the SDK loader", async () => {
		const report = await loadAgentPluginPackages({
			pluginPaths: [WEB_ROOT],
			cwd: APP_ROOT,
			pluginDataRoot: tempDir("web-data"),
		});
		const plugin = report.plugins.find(
			(entry) => entry.manifest.name === WEB_PLUGIN_NAME,
		);
		expect(plugin?.skills.map((skill) => skill.metadata.name)).toEqual([
			WEB_SKILL_NAME,
		]);
		expect(
			report.diagnostics.filter((entry) => entry.pluginName === WEB_PLUGIN_NAME),
		).toEqual([]);
		const description = plugin?.skills[0]?.metadata.description ?? "";
		expect(description.length).toBeGreaterThan(100);
		expect(description.length).toBeLessThanOrEqual(1024);
	});

	it("stays under 400 lines and every file it names exists", () => {
		const skill = readFileSync(join(SKILL_ROOT, "SKILL.md"), "utf8");
		expect(skill.split("\n").length).toBeLessThan(400);
		const named = new Set(
			[...skill.matchAll(/`((?:reference|templates|examples)\/[\w./-]+)`/g)].map(
				(m) => m[1],
			),
		);
		for (const script of skill.matchAll(/\b([a-z-]+\.ps1)\b/g)) {
			named.add(`scripts/${script[1]}`);
		}
		expect(named.size).toBeGreaterThan(8);
		for (const path of named) {
			expect(existsSync(join(SKILL_ROOT, path)), path).toBe(true);
		}
	});

	it("keeps the safety rules that matter", () => {
		const skill = readFileSync(join(SKILL_ROOT, "SKILL.md"), "utf8");
		expect(skill).toMatch(/No secrets in scripts/);
		expect(skill).toMatch(/No remote code/);
		expect(skill).toMatch(/Never send page data off the page/);
		expect(skill).toMatch(/Stop and ask the user before building anything that signs in, buys/);
	});
});

describe.skipIf(!onWindows)("userscript lint (PowerShell)", () => {
	it("passes the template and the worked example", () => {
		for (const file of [
			join(SKILL_ROOT, "templates", "userscript.user.js"),
			join(EXAMPLE, "copy-as-markdown.user.js"),
		]) {
			const { status, json } = runScript("lint-userscript.ps1", ["-Script", file]);
			expect(json.ok, file).toBe(true);
			expect(status).toBe(0);
		}
	});

	it("fails the deliberately bad script on each planted mistake", () => {
		const { status, json } = runScript("lint-userscript.ps1", [
			"-Script",
			join(EXAMPLE, "bad.user.js"),
		]);
		expect(status).toBe(1);
		expect(rules(json)).toEqual(
			expect.arrayContaining([
				"missing-version",
				"include-instead-of-match",
				"gm-not-granted",
				"xhr-without-connect",
				"eval",
				"require-http",
				"require-unpinned",
			]),
		);
	});

	it("catches a credential written into a script", () => {
		const dir = tempDir("secret");
		const file = join(dir, "leaky.user.js");
		// Built at run time so no credential-shaped literal sits in this repo.
		const fake = ["sk", "-", "x".repeat(8), "0123456789abcdef"].join("");
		writeFileSync(
			file,
			[
				"// ==UserScript==",
				"// @name Leaky",
				"// @version 1.0.0",
				"// @match https://example.com/*",
				"// @grant none",
				"// ==/UserScript==",
				`fetch("https://example.com/?k=${fake}");`,
			].join("\n"),
		);
		const { status, json } = runScript("lint-userscript.ps1", ["-Script", file]);
		expect(status).toBe(1);
		expect(rules(json)).toContain("secret");
	});
});

describe.skipIf(!onWindows)("extension check (PowerShell)", () => {
	it("passes the MV3 template", () => {
		const { status, json } = runScript("check-extension.ps1", [
			"-Dir",
			join(SKILL_ROOT, "templates", "mv3"),
		]);
		expect(rules(json)).toEqual([]);
		expect(status).toBe(0);
	});

	it("fails an MV2-shaped extension with remote code", () => {
		const dir = tempDir("badext");
		writeFileSync(
			join(dir, "manifest.json"),
			JSON.stringify({
				manifest_version: 2,
				name: "x",
				version: "1",
				background: { scripts: ["bg.js"], persistent: true },
				permissions: ["<all_urls>", "webRequestBlocking"],
			}),
		);
		writeFileSync(join(dir, "bg.js"), 'importScripts("https://cdn.example.com/x.js");');
		const { status, json } = runScript("check-extension.ps1", ["-Dir", dir]);
		expect(status).toBe(1);
		expect(rules(json)).toEqual(
			expect.arrayContaining([
				"manifest-version",
				"background-scripts",
				"host-in-permissions",
				"webrequest-blocking",
				"remote-code",
			]),
		);
	});
});

describe.skipIf(!canRunBrowser)("headless userscript test (Edge/Chrome)", () => {
	it("runs the worked example against the late-loading fixture and passes", () => {
		const { status, json } = runScript("test-userscript.ps1", [
			"-Script",
			join(EXAMPLE, "copy-as-markdown.user.js"),
			"-Fixture",
			join(EXAMPLE, "fixture.html"),
			"-Assert",
			join(EXAMPLE, "assert.js"),
		]);
		expect(json.errors).toEqual([]);
		expect(json.failed).toBe(0);
		expect(json.passed).toBe(5);
		expect(status).toBe(0);
	}, 180_000);

	it("fails when the script loses a grant it needs", () => {
		const dir = tempDir("nogrant");
		const script = readFileSync(join(EXAMPLE, "copy-as-markdown.user.js"), "utf8")
			.split("\n")
			.filter((line) => !/@grant\s+GM[._]setClipboard/.test(line))
			.join("\n");
		const file = join(dir, "no-clipboard-grant.user.js");
		writeFileSync(file, script);
		const { status, json } = runScript("test-userscript.ps1", [
			"-Script",
			file,
			"-Fixture",
			join(EXAMPLE, "fixture.html"),
			"-Assert",
			join(EXAMPLE, "assert.js"),
		]);
		expect(status).toBe(1);
		expect(json.ok).toBe(false);
		expect(json.granted).not.toContain("GM_setClipboard");
	}, 180_000);

	it("runs the MV3 content script, which has no metadata block or grants", () => {
		const dir = tempDir("cs");
		const fixture = join(dir, "page.html");
		writeFileSync(fixture, "<!doctype html><html><head></head><body><main>hi</main></body></html>");
		const assert = join(dir, "assert.js");
		writeFileSync(
			assert,
			"check('one box', document.querySelectorAll('main > [data-example-tool]').length === 1);",
		);
		const { status, json } = runScript("test-userscript.ps1", [
			"-Script",
			join(SKILL_ROOT, "templates", "mv3", "content.js"),
			"-Fixture",
			fixture,
			"-Assert",
			assert,
		]);
		expect(json.mode).toBe("content-script");
		expect(json.errors).toEqual([]);
		expect(json.passed).toBe(1);
		expect(status).toBe(0);
	}, 180_000);
});
