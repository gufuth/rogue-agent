import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadAgentPluginPackages } from "@cline/core";
import { describe, expect, it } from "vitest";
import {
	HABITS_PLUGIN_NAME,
	habitsAgentPluginPaths,
	MEDIA_PLUGIN_NAME,
	mediaAgentPluginPaths,
	parseMediaDoctorReport,
	readMediaToolsSettings,
	resolveBundledHabitsPluginRoot,
	resolveBundledMediaPluginRoot,
	writeMediaToolsSettings,
} from "./media-tools";

const APP_ROOT = resolve(__dirname, "..");
const PLUGIN_ROOT = join(APP_ROOT, "bundled-plugins", MEDIA_PLUGIN_NAME);
const SCRIPTS = join(PLUGIN_ROOT, "skills", "media-tools", "scripts");
const onWindows = process.platform === "win32";

function tempDir(label: string): string {
	return mkdtempSync(join(tmpdir(), `rogue-media-${label}-`));
}

describe("media doctor report parsing", () => {
	it("keeps known fields and drops bad entries", () => {
		const report = parseMediaDoctorReport(
			`\uFEFF${JSON.stringify({
				schema: 1,
				checkedAt: "2026-10-26T00:00:00Z",
				toolsFolder: null,
				toolsFolderExists: false,
				tools: [
					{
						id: "ffmpeg",
						label: "FFmpeg",
						tier: 0,
						found: true,
						path: "C:\\ffmpeg\\bin\\ffmpeg.exe",
						version: "7.1",
						details: { license: "GPL", libass: true, nested: { x: 1 } },
					},
					{ label: "no id" },
					"junk",
				],
			})}`,
		);
		expect(report.tools).toHaveLength(1);
		expect(report.tools[0]).toMatchObject({
			id: "ffmpeg",
			found: true,
			installHint: null,
			details: { license: "GPL", libass: true },
		});
		expect(report.tools[0]?.details).not.toHaveProperty("nested");
	});

	it("rejects output that is not a report", () => {
		expect(() => parseMediaDoctorReport("")).toThrow();
		expect(() => parseMediaDoctorReport("{not json")).toThrow();
		expect(() => parseMediaDoctorReport('{"schema":2,"tools":[]}')).toThrow();
	});
});

describe("media tools settings", () => {
	it("saves, reads back and clears the tools folder", () => {
		const dir = tempDir("settings");
		const file = join(dir, "settings", "media-tools.json");
		expect(readMediaToolsSettings(file)).toEqual({ toolsFolder: null });
		expect(writeMediaToolsSettings(dir, file)).toEqual({ toolsFolder: dir });
		expect(readMediaToolsSettings(file)).toEqual({ toolsFolder: dir });
		expect(writeMediaToolsSettings("", file)).toEqual({ toolsFolder: null });
		expect(readMediaToolsSettings(file)).toEqual({ toolsFolder: null });
	});

	it("refuses relative, missing and web paths", () => {
		const file = join(tempDir("settings-bad"), "media-tools.json");
		expect(() => writeMediaToolsSettings("tools", file)).toThrow();
		expect(() =>
			writeMediaToolsSettings(join(tmpdir(), "no-such-folder-xyz"), file),
		).toThrow();
		expect(() => writeMediaToolsSettings("https://example.com/x", file)).toThrow();
		expect(existsSync(file)).toBe(false);
	});
});

describe("bundled media plugin", () => {
	it("is found from the app folder in development", () => {
		expect(resolveBundledMediaPluginRoot({ cwd: APP_ROOT })).toBe(PLUGIN_ROOT);
	});

	it("is only given to local sessions", () => {
		expect(mediaAgentPluginPaths(false, PLUGIN_ROOT)).toEqual([PLUGIN_ROOT]);
		expect(mediaAgentPluginPaths(true, PLUGIN_ROOT)).toEqual([]);
		expect(mediaAgentPluginPaths(false, "")).toEqual([]);
	});

	it("loads its skills with no problems through the SDK loader", async () => {
		const report = await loadAgentPluginPackages({
			pluginPaths: [PLUGIN_ROOT],
			cwd: APP_ROOT,
			pluginDataRoot: tempDir("plugin-data"),
		});
		const plugin = report.plugins.find(
			(entry) => entry.manifest.name === MEDIA_PLUGIN_NAME,
		);
		expect(plugin).toBeDefined();
		// The plugin ships two skills: media-tools and the read-only tool-finder.
		expect(plugin?.skills.map((skill) => skill.metadata.name).sort()).toEqual([
			"media-tools",
			"tool-finder",
		]);
		expect(
			report.diagnostics.filter(
				(entry) => entry.pluginName === MEDIA_PLUGIN_NAME,
			),
		).toEqual([]);
	});

	it("has no em-dashes in the skill text", () => {
		for (const file of [
			join(PLUGIN_ROOT, "skills", "media-tools", "SKILL.md"),
			join(PLUGIN_ROOT, "skills", "media-tools", "gpu-extras.md"),
		]) {
			expect(readFileSync(file, "utf8")).not.toContain("\u2014");
		}
	});
});

describe("bundled habits plugin", () => {
	const HABITS_ROOT = join(APP_ROOT, "bundled-plugins", HABITS_PLUGIN_NAME);
	const EXPECTED = [
		"be-ambitious",
		"fire-in-the-hole",
		"point-me-to-it",
		"status-card",
		"verify-before-you-claim",
		"wait-what",
		"whetstone",
	];

	it("is found from the app folder and given only to local sessions", () => {
		expect(resolveBundledHabitsPluginRoot({ cwd: APP_ROOT })).toBe(HABITS_ROOT);
		expect(habitsAgentPluginPaths(false, HABITS_ROOT)).toEqual([HABITS_ROOT]);
		expect(habitsAgentPluginPaths(true, HABITS_ROOT)).toEqual([]);
		expect(habitsAgentPluginPaths(false, "")).toEqual([]);
	});

	it("loads seven skills with no problems through the SDK loader", async () => {
		const report = await loadAgentPluginPackages({
			pluginPaths: [HABITS_ROOT],
			cwd: APP_ROOT,
			pluginDataRoot: tempDir("habits-data"),
		});
		const plugin = report.plugins.find(
			(entry) => entry.manifest.name === HABITS_PLUGIN_NAME,
		);
		expect(plugin?.skills.map((skill) => skill.metadata.name).sort()).toEqual(
			EXPECTED,
		);
		expect(
			report.diagnostics.filter(
				(entry) => entry.pluginName === HABITS_PLUGIN_NAME,
			),
		).toEqual([]);
	});

	it("has no em-dashes and no project-specific names in the skill text", () => {
		for (const name of EXPECTED) {
			const text = readFileSync(join(HABITS_ROOT, "skills", name, "SKILL.md"), "utf8");
			expect(text).not.toContain("\u2014");
			expect(text).not.toMatch(/Project Zero|Commander|Cowork/);
		}
	});
});

function runPowerShell(
	script: string,
	args: string[],
	env?: NodeJS.ProcessEnv,
): { status: number | null; stdout: string } {
	const result = spawnSync(
		"powershell.exe",
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			join(SCRIPTS, script),
			...args,
		],
		{ encoding: "utf8", windowsHide: true, timeout: 60_000, env },
	);
	return { status: result.status, stdout: result.stdout ?? "" };
}

function fakePathEnv(dir: string): NodeJS.ProcessEnv {
	const windows = process.env.SystemRoot ?? "C:\\Windows";
	return {
		...process.env,
		PATH: [
			dir,
			join(windows, "System32"),
			join(windows, "System32", "WindowsPowerShell", "v1.0"),
		].join(";"),
	};
}

describe.skipIf(!onWindows)("doctor.ps1 with a fake PATH", () => {
	it(
		"finds fake ffmpeg and yt-dlp and reads the build options",
		() => {
			const dir = tempDir("fake-path");
			writeFileSync(
				join(dir, "ffmpeg.cmd"),
				"@echo off\r\necho ffmpeg version 7.1-test Copyright (c) the FFmpeg developers\r\necho configuration: --enable-gpl --enable-libass --enable-libfreetype\r\n",
			);
			writeFileSync(
				join(dir, "yt-dlp.cmd"),
				"@echo off\r\necho 2026.01.01\r\n",
			);
			const result = runPowerShell(
				"doctor.ps1",
				["-TestMode"],
				fakePathEnv(dir),
			);
			const report = parseMediaDoctorReport(result.stdout);
			const ffmpeg = report.tools.find((tool) => tool.id === "ffmpeg");
			expect(ffmpeg).toMatchObject({ found: true, installHint: null });
			expect(ffmpeg?.version).toContain("7.1-test");
			expect(ffmpeg?.details).toMatchObject({
				license: "GPL",
				libass: true,
				libvmaf: false,
				freetype: true,
			});
			expect(report.tools.find((tool) => tool.id === "yt-dlp")).toMatchObject(
				{ found: true, version: "2026.01.01" },
			);
			expect(
				report.tools.find((tool) => tool.id === "ffprobe"),
			).toMatchObject({ found: false });
		},
		60_000,
	);

	it(
		"gives install hints when nothing is installed",
		() => {
			const dir = tempDir("empty-path");
			const result = runPowerShell(
				"doctor.ps1",
				["-TestMode"],
				fakePathEnv(dir),
			);
			const report = parseMediaDoctorReport(result.stdout);
			expect(report.tools.find((tool) => tool.id === "ffmpeg")).toMatchObject(
				{ found: false, installHint: "winget install Gyan.FFmpeg" },
			);
			expect(report.tools.find((tool) => tool.id === "darkir")?.found).toBe(
				false,
			);
		},
		60_000,
	);

	it(
		"reports LGPL builds",
		() => {
			const dir = tempDir("lgpl-path");
			writeFileSync(
				join(dir, "ffmpeg.cmd"),
				"@echo off\r\necho ffmpeg version 6.0-lgpl\r\necho configuration: --enable-shared\r\n",
			);
			const report = parseMediaDoctorReport(
				runPowerShell("doctor.ps1", ["-TestMode"], fakePathEnv(dir)).stdout,
			);
			expect(
				report.tools.find((tool) => tool.id === "ffmpeg")?.details,
			).toMatchObject({ license: "LGPL", libass: false });
		},
		60_000,
	);
});

describe.skipIf(!onWindows)("ffmpeg-safe.ps1 command guard", () => {
	const dir = tempDir("guard");
	const input = join(dir, "in.mp4");
	const existing = join(dir, "media-out", "taken.mp4");
	if (onWindows) {
		writeFileSync(input, "not really a video");
		mkdirSync(join(dir, "media-out"), { recursive: true });
		writeFileSync(existing, "already here");
		writeFileSync(join(dir, "media-out", "seq_001.jpg"), "frame");
	}
	let count = 0;
	function check(args: string[]): number | null {
		count += 1;
		const job = join(dir, `job-${count}.json`);
		writeFileSync(job, JSON.stringify({ summary: "test job", args }));
		return runPowerShell("ffmpeg-safe.ps1", [job, "-CheckOnly"]).status;
	}
	const out = (name: string) => join(dir, "media-out", name);

	it(
		"passes a normal trim and a no-file check",
		() => {
			expect(
				check(["-ss", "1", "-i", input, "-t", "2", "-c", "copy", out("a.mp4")]),
			).toBe(0);
			expect(
				check(["-i", input, "-af", "silencedetect=n=-30dB:d=0.5", "-f", "null", "-"]),
			).toBe(0);
		},
		60_000,
	);

	it(
		"refuses network inputs, -y, existing outputs and the source",
		() => {
			expect(
				check(["-i", "https://example.com/a.mp4", out("b.mp4")]),
			).toBe(2);
			expect(check(["-y", "-i", input, out("c.mp4")])).toBe(2);
			expect(check(["-i", input, existing])).toBe(2);
			expect(check(["-i", input, input])).toBe(2);
		},
		60_000,
	);

	it(
		"treats a numbered output name as one output",
		() => {
			expect(check(["-i", input, "-vsync", "vfr", out("new_%03d.jpg")])).toBe(0);
			expect(check(["-i", input, "-vsync", "vfr", out("seq_%03d.jpg")])).toBe(2);
		},
		60_000,
	);

	it(
		"refuses two outputs, missing inputs and file-reading filters",
		() => {
			expect(check(["-i", input, out("d.mp4"), out("e.mp4")])).toBe(2);
			expect(check(["-i", join(dir, "missing.mp4"), out("f.mp4")])).toBe(2);
			expect(
				check(["-i", input, "-vf", "movie=C\\:/secret.png[m];[0][m]overlay", out("g.mp4")]),
			).toBe(2);
			expect(
				check(["-i", input, "-filter_complex_script", input, out("h.mp4")]),
			).toBe(2);
		},
		60_000,
	);
});
