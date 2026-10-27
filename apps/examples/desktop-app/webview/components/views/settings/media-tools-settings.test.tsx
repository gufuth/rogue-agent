// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MediaDoctorReport, MediaToolsSettings } from "./media-tools-settings";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke },
	isTauriAvailable: vi.fn(() => false),
	openExternalUrl: vi.fn(),
}));

const REPORT: MediaDoctorReport = {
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
			note: null,
			installHint: null,
			details: { license: "GPL", libass: true },
		},
		{
			id: "yt-dlp",
			label: "yt-dlp",
			tier: 1,
			found: false,
			path: null,
			version: null,
			note: null,
			installHint: "winget install yt-dlp.yt-dlp",
			details: {},
		},
	],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	invoke.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("MediaToolsSettings", () => {
	it("shows found tools in blue and missing ones with an install hint", async () => {
		invoke.mockResolvedValue(REPORT);
		await act(async () => root.render(<MediaToolsSettings />));
		expect(invoke).toHaveBeenCalledWith("get_media_doctor");
		const found = container.querySelector('[data-found="true"]');
		const missing = container.querySelector('[data-found="false"]');
		expect(found?.textContent).toContain("FFmpeg");
		expect(found?.querySelector(".bg-blue-500")).not.toBeNull();
		expect(missing?.textContent).toContain("winget install yt-dlp.yt-dlp");
		expect(missing?.querySelector(".bg-blue-500")).toBeNull();
		expect(container.textContent).toContain("1 of 2 found.");
		expect(container.innerHTML).not.toMatch(/green/);
	});

	it("shows a plain error when the check gives no result", async () => {
		invoke.mockResolvedValue({ telemetryOptOut: false });
		await act(async () => root.render(<MediaToolsSettings />));
		expect(container.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not check media tools",
		);
	});
});
