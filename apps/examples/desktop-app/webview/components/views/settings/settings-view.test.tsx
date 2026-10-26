// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	APP_FONT_SIZE_STORAGE_KEY,
	applyAppZoomAction,
} from "@/lib/app-font-size";
import {
	ASK_BEFORE_TOOLS_STORAGE_KEY,
	autoApproveToolsForNewSession,
} from "@/lib/tool-approval-setting";
import { SettingsView } from "./settings-view";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/desktop-client", () => ({
	desktopClient: { invoke },
	isTauriAvailable: vi.fn(() => false),
	openExternalUrl: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;

class ResizeObserverStub {
	disconnect() {}
	observe() {}
	unobserve() {}
}

beforeEach(() => {
	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: ResizeObserverStub,
	});
	if (typeof window.localStorage.clear !== "function") {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: window.sessionStorage,
		});
	}
	window.localStorage.clear();
	document.documentElement.style.removeProperty("font-size");
	delete document.documentElement.dataset.clineFontSize;
	invoke.mockReset();
	invoke.mockResolvedValue({
		telemetryOptOut: false,
		autoUpdateEnabled: true,
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("SettingsView font size", () => {
	it("loads the saved size and updates it from the General settings controls", async () => {
		window.localStorage.setItem(APP_FONT_SIZE_STORAGE_KEY, "17");

		await act(async () => {
			root.render(
				<SettingsView
					onExportDiagnostics={vi.fn()}
					onNavigateSection={vi.fn()}
					section="General"
				/>,
			);
		});

		const slider = container.querySelector<HTMLElement>(
			'[role="slider"][aria-label="Font size"]',
		);
		const increaseButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Increase font size"]',
		);
		expect(slider?.getAttribute("aria-valuenow")).toBe("17");
		expect(increaseButton).not.toBeNull();
		expect(increaseButton?.disabled).toBe(false);
		expect(container.textContent).toContain("17px");

		await act(async () => {
			increaseButton?.click();
		});

		expect(window.localStorage.getItem(APP_FONT_SIZE_STORAGE_KEY)).toBe("18");
		expect(document.documentElement.style.fontSize).toBe("18px");
		const updatedSlider = container.querySelector<HTMLElement>(
			'[role="slider"][aria-label="Font size"]',
		);
		expect(updatedSlider).toBe(slider);
		expect(updatedSlider?.getAttribute("aria-valuenow")).toBe("18");

		await act(async () => {
			updatedSlider?.focus();
			updatedSlider?.dispatchEvent(
				new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }),
			);
		});

		expect(window.localStorage.getItem(APP_FONT_SIZE_STORAGE_KEY)).toBe("19");
		expect(document.documentElement.style.fontSize).toBe("19px");
		expect(updatedSlider?.getAttribute("aria-valuenow")).toBe("19");

		await act(async () => {
			applyAppZoomAction("zoom-in");
		});

		expect(window.localStorage.getItem(APP_FONT_SIZE_STORAGE_KEY)).toBe("20");
		expect(container.textContent).toContain("20px");
		expect(updatedSlider?.getAttribute("aria-valuenow")).toBe("20");
		expect(increaseButton?.disabled).toBe(true);
	});
});

describe("SettingsView telemetry and updates", () => {
	const render = async () => {
		await act(async () => {
			root.render(
				<SettingsView
					onExportDiagnostics={vi.fn()}
					onNavigateSection={vi.fn()}
					section="General"
				/>,
			);
		});
	};
	const telemetrySwitch = () =>
		container.querySelector<HTMLButtonElement>('[aria-label="Telemetry"]');

	it("shows telemetry off and unavailable when the sidecar says nothing can be sent", async () => {
		invoke.mockResolvedValue({
			telemetryOptOut: true,
			telemetryAvailable: false,
			autoUpdateEnabled: true,
		});
		await render();
		expect(container.textContent).toContain("sends no error or usage reports");
		const sw = telemetrySwitch();
		expect(sw).not.toBeNull();
		expect((sw as HTMLInputElement).checked).toBe(false);
		expect(sw?.disabled).toBe(true);
	});

	it("no longer offers the inert CLI auto-update switch", async () => {
		await render();
		expect(container.textContent).not.toContain("Keep CLI up to date");
	});
});

describe("SettingsView ask before running tools", () => {
	const render = async () => {
		await act(async () => {
			root.render(
				<SettingsView
					onExportDiagnostics={vi.fn()}
					onNavigateSection={vi.fn()}
					section="General"
				/>,
			);
		});
	};
	const askSwitch = () =>
		container.querySelector<HTMLButtonElement>(
			'[aria-label="Ask before running commands and edits"]',
		);

	it("is off by default and saves the choice for new sessions", async () => {
		await render();
		expect(container.textContent).toContain(
			"A session that is already running keeps the setting it started with. New sessions use the current setting.",
		);
		const sw = askSwitch();
		expect(sw).not.toBeNull();
		expect((sw as HTMLInputElement).checked).toBe(false);
		expect(autoApproveToolsForNewSession()).toBe(true);

		await act(async () => sw?.click());

		expect((askSwitch() as HTMLInputElement).checked).toBe(true);
		expect(window.localStorage.getItem(ASK_BEFORE_TOOLS_STORAGE_KEY)).toBe(
			"true",
		);
		expect(autoApproveToolsForNewSession()).toBe(false);

		await act(async () => askSwitch()?.click());
		expect(
			window.localStorage.getItem(ASK_BEFORE_TOOLS_STORAGE_KEY),
		).toBeNull();
		expect(autoApproveToolsForNewSession()).toBe(true);
	});

	it("shows a saved choice as on", async () => {
		window.localStorage.setItem(ASK_BEFORE_TOOLS_STORAGE_KEY, "true");
		await render();
		expect((askSwitch() as HTMLInputElement).checked).toBe(true);
	});
});
