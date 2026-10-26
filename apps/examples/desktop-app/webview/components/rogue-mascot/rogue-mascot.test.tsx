// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentStatus, agentStatusCopy } from "./agent-status";
import { MASCOT_SVG } from "./mascot-svgs.generated";
import { mascotAspectRatio, RogueMascot } from "./rogue-mascot";

let container: HTMLDivElement;
let root: Root;

function parsedSvg(markup: string): string {
	const template = document.createElement("template");
	template.innerHTML = markup.trim();
	return template.content.querySelector("svg")?.outerHTML ?? "";
}

function renderedSvg(): string {
	return (
		container.querySelector('[data-layer="current"] > svg')?.outerHTML ?? ""
	);
}

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	document.documentElement.classList.add("dark");
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.documentElement.classList.remove("dark");
});

describe("RogueMascot", () => {
	it("renders the same black art in dark and light themes", async () => {
		await act(async () => root.render(<RogueMascot state="working" />));
		const mascot = container.querySelector('[data-testid="rogue-mascot"]');
		expect(mascot?.hasAttribute("data-theme")).toBe(false);
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.working));

		await act(async () => {
			document.documentElement.classList.remove("dark");
			await Promise.resolve();
		});
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.working));
		expect(renderedSvg()).not.toContain("inverse");
	});

	it("sizes the box from the art's own viewBox so the feet sit on its base", async () => {
		await act(async () =>
			root.render(<RogueMascot size={146} state="working" />),
		);
		const mascot = container.querySelector<HTMLElement>(
			'[data-testid="rogue-mascot"]',
		);
		expect(mascotAspectRatio("working")).toBeCloseTo(187 / 124);
		expect(mascot?.style.width).toBe("146px");
		expect(mascot?.style.height).toBe("");
		expect(Number(mascot?.style.aspectRatio)).toBeCloseTo(187 / 124);
	});

	it("is decorative by default and labelled only when asked", async () => {
		await act(async () => root.render(<RogueMascot state="idle" />));
		const mascot = container.querySelector('[data-testid="rogue-mascot"]');
		expect(mascot?.getAttribute("aria-hidden")).toBe("true");
		expect(mascot?.getAttribute("role")).toBeNull();

		await act(async () =>
			root.render(<RogueMascot label="Rogue Agent is idle" state="idle" />),
		);
		expect(mascot?.getAttribute("aria-hidden")).toBeNull();
		expect(mascot?.getAttribute("role")).toBe("img");
		expect(mascot?.getAttribute("aria-label")).toBe("Rogue Agent is idle");
	});

	it("swaps the art on a state change without an extra layer under reduced motion", async () => {
		// jsdom has no matchMedia, which the mascot treats as reduced motion.
		await act(async () => root.render(<RogueMascot state="idle" />));
		await act(async () => root.render(<RogueMascot state="error" />));
		const mascot = container.querySelector('[data-testid="rogue-mascot"]');
		expect(mascot?.getAttribute("data-state")).toBe("error");
		expect(mascot?.hasAttribute("data-reduced-motion")).toBe(true);
		expect(container.querySelectorAll(".rogue-mascot__layer")).toHaveLength(1);
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.error));
	});
});

describe("AgentStatus", () => {
	it("renders nothing for idle", async () => {
		await act(async () => root.render(<AgentStatus state="idle" />));
		expect(container.innerHTML).toBe("");
		expect(agentStatusCopy("idle")).toBeNull();
	});

	it("labels an error with the error token and keeps the detail in body text", async () => {
		await act(async () =>
			root.render(<AgentStatus recoveryInBanner state="error" />),
		);
		const title = container.querySelector('[data-testid="agent-status-title"]');
		expect(title?.textContent).toBe("Error");
		expect(title?.className).toContain("rogue-error-label");
		const detail = container.querySelector(
			'[data-testid="agent-status-detail"]',
		);
		expect(detail?.className).not.toContain("rogue-error-label");
		expect(detail?.textContent).toContain("notice below");
		// The mascot is hidden from assistive tech; the live text carries state.
		expect(
			container
				.querySelector('[data-testid="rogue-mascot"]')
				?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(container.querySelector('[role="status"]')).not.toBeNull();
	});

	it("tells the owner nothing runs until they decide", async () => {
		await act(async () => root.render(<AgentStatus state="approval" />));
		expect(container.textContent).toContain("Waiting for your approval");
		expect(container.textContent).toContain("Approve or Reject");
	});
});
