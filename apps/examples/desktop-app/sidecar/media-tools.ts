import { execFile } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { resolveClineDataDir } from "@cline/core";
import { linuxResourceCandidates } from "./remote-helper";

/**
 * Built-in media tools: one bundled Agent Plugin ("rogue-media") with one
 * layered skill, plus a doctor that reports which media tools this computer
 * already has. Nothing is installed or downloaded; tools are detect-only.
 */

export const MEDIA_PLUGIN_NAME = "rogue-media";
/** Text-only working habits (verify before claiming, status card, ...). */
export const HABITS_PLUGIN_NAME = "rogue-habits";
const DOCTOR_SCRIPT = join("skills", "media-tools", "scripts", "doctor.ps1");
const DOCTOR_TIMEOUT_MS = 60_000;

export function resolveBundledPluginRoot(
	pluginName: string,
	options: { execPath?: string; cwd?: string } = {},
): string | undefined {
	const bundledPlugin = join("bin", "bundled-plugins", pluginName);
	const executableDirectory = dirname(options.execPath ?? process.execPath);
	const cwd = options.cwd ?? process.cwd();
	return [
		join(executableDirectory, bundledPlugin),
		join(executableDirectory, "..", "Resources", bundledPlugin),
		...linuxResourceCandidates(executableDirectory, bundledPlugin),
		// In development the source folder wins over a copy left by an older build.
		join(cwd, "bundled-plugins", pluginName),
		join(cwd, "src-tauri", bundledPlugin),
	].find((candidate) => existsSync(join(candidate, "plugin.json")));
}

export function resolveBundledMediaPluginRoot(
	options: { execPath?: string; cwd?: string } = {},
): string | undefined {
	return resolveBundledPluginRoot(MEDIA_PLUGIN_NAME, options);
}

export function resolveBundledHabitsPluginRoot(
	options: { execPath?: string; cwd?: string } = {},
): string | undefined {
	return resolveBundledPluginRoot(HABITS_PLUGIN_NAME, options);
}

export interface MediaToolEntry {
	id: string;
	label: string;
	tier: number;
	found: boolean;
	path: string | null;
	version: string | null;
	note: string | null;
	installHint: string | null;
	details: Record<string, string | number | boolean | null>;
}

export interface MediaDoctorReport {
	schema: 1;
	checkedAt: string;
	toolsFolder: string | null;
	toolsFolderExists: boolean;
	tools: MediaToolEntry[];
}

function asText(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Validates the doctor's JSON. Throws on anything that is not a report. */
export function parseMediaDoctorReport(raw: string): MediaDoctorReport {
	const text = raw.replace(/^﻿/, "").trim();
	const start = text.indexOf("{");
	if (start < 0) throw new Error("Media check returned no result.");
	let data: unknown;
	try {
		data = JSON.parse(text.slice(start));
	} catch {
		throw new Error("Media check returned an unreadable result.");
	}
	if (!data || typeof data !== "object") {
		throw new Error("Media check returned an unreadable result.");
	}
	const record = data as Record<string, unknown>;
	if (record.schema !== 1 || !Array.isArray(record.tools)) {
		throw new Error("Media check returned an unexpected result.");
	}
	const tools: MediaToolEntry[] = [];
	for (const item of record.tools) {
		if (!item || typeof item !== "object") continue;
		const tool = item as Record<string, unknown>;
		const id = asText(tool.id);
		if (!id) continue;
		const details: MediaToolEntry["details"] = {};
		if (tool.details && typeof tool.details === "object") {
			for (const [key, value] of Object.entries(
				tool.details as Record<string, unknown>,
			)) {
				if (
					value === null ||
					typeof value === "string" ||
					typeof value === "number" ||
					typeof value === "boolean"
				) {
					details[key] = value;
				}
			}
		}
		tools.push({
			id,
			label: asText(tool.label) ?? id,
			tier: typeof tool.tier === "number" ? tool.tier : 0,
			found: tool.found === true,
			path: asText(tool.path),
			version: asText(tool.version),
			note: asText(tool.note),
			installHint: asText(tool.installHint),
			details,
		});
	}
	return {
		schema: 1,
		checkedAt: asText(record.checkedAt) ?? new Date().toISOString(),
		toolsFolder: asText(record.toolsFolder),
		toolsFolderExists: record.toolsFolderExists === true,
		tools,
	};
}

// ── Settings (own file: core global settings strip unknown keys) ───────────

export interface MediaToolsSettings {
	toolsFolder: string | null;
}

export function resolveMediaToolsSettingsPath(): string {
	return join(resolveClineDataDir(), "settings", "media-tools.json");
}

export function readMediaToolsSettings(
	path = resolveMediaToolsSettingsPath(),
): MediaToolsSettings {
	try {
		const parsed = JSON.parse(
			readFileSync(path, "utf8").replace(/^﻿/, ""),
		) as Record<string, unknown>;
		return { toolsFolder: asText(parsed.toolsFolder) };
	} catch {
		return { toolsFolder: null };
	}
}

/** Saves the optional tools folder. Empty clears it. Written atomically. */
export function writeMediaToolsSettings(
	toolsFolder: string | null,
	path = resolveMediaToolsSettingsPath(),
): MediaToolsSettings {
	const cleaned = asText(toolsFolder);
	if (cleaned) {
		if (/^[a-z][a-z0-9+.-]+:\/\//i.test(cleaned) || !isAbsolute(cleaned)) {
			throw new Error("Use a full folder path on this computer.");
		}
		let isDirectory = false;
		try {
			isDirectory = statSync(cleaned).isDirectory();
		} catch {
			isDirectory = false;
		}
		if (!isDirectory) throw new Error("That folder does not exist.");
	}
	const settings: MediaToolsSettings = {
		toolsFolder: cleaned ? resolve(cleaned) : null,
	};
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(settings, null, "\t")}\n`, "utf8");
	renameSync(temp, path);
	return settings;
}

// ── Doctor ─────────────────────────────────────────────────────────────────

export interface RunMediaDoctorOptions {
	pluginRoot?: string;
	toolsFolder?: string | null;
	timeoutMs?: number;
	extraArgs?: string[];
	env?: NodeJS.ProcessEnv;
}

/**
 * Runs the skill's doctor.ps1 (the single detector, shared with the agent)
 * hidden, with a timeout, and parses its JSON. Only `--version`-style probes.
 */
export function runMediaDoctor(
	options: RunMediaDoctorOptions = {},
): Promise<MediaDoctorReport> {
	const pluginRoot = options.pluginRoot ?? resolveBundledMediaPluginRoot();
	if (!pluginRoot) {
		return Promise.reject(new Error("Media tools are missing from this install."));
	}
	if (process.platform !== "win32") {
		return Promise.reject(
			new Error("The media check runs on Windows only for now."),
		);
	}
	const script = join(pluginRoot, DOCTOR_SCRIPT);
	const toolsFolder =
		options.toolsFolder === undefined
			? readMediaToolsSettings().toolsFolder
			: options.toolsFolder;
	const args = [
		"-NoProfile",
		"-NonInteractive",
		"-ExecutionPolicy",
		"Bypass",
		"-File",
		script,
	];
	if (toolsFolder) args.push("-ToolsFolder", toolsFolder);
	if (options.extraArgs) args.push(...options.extraArgs);
	return new Promise((resolvePromise, reject) => {
		execFile(
			"powershell.exe",
			args,
			{
				windowsHide: true,
				timeout: options.timeoutMs ?? DOCTOR_TIMEOUT_MS,
				maxBuffer: 4 * 1024 * 1024,
				encoding: "utf8",
				env: options.env ?? process.env,
			},
			(error, stdout) => {
				if (error && !stdout) {
					reject(
						new Error(
							error.killed
								? "The media check took too long and was stopped."
								: "The media check could not run.",
						),
					);
					return;
				}
				try {
					resolvePromise(parseMediaDoctorReport(stdout));
				} catch (parseError) {
					reject(parseError);
				}
			},
		);
	});
}

/** Plugin paths for a local session; remote (ssh) sessions get none. */
export function mediaAgentPluginPaths(
	isRemote: boolean,
	pluginRoot = resolveBundledMediaPluginRoot(),
): string[] {
	if (isRemote || !pluginRoot) return [];
	return [pluginRoot];
}

/** Same rule for the working-habits skills: local sessions only. */
export function habitsAgentPluginPaths(
	isRemote: boolean,
	pluginRoot = resolveBundledHabitsPluginRoot(),
): string[] {
	if (isRemote || !pluginRoot) return [];
	return [pluginRoot];
}
