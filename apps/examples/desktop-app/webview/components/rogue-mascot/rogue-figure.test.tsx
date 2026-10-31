// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIGURE_SVG } from "./mascot-svgs.generated";
import {
	FIGURE_FRAME,
	figureAspectRatio,
	RogueFigure,
	type RogueFigureName,
} from "./rogue-figure";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const NAMES = Object.keys(FIGURE_SVG) as RogueFigureName[];

describe("RogueFigure", () => {
	it("ships each art file verbatim", () => {
		for (const name of NAMES) {
			const file = readFileSync(
				join(__dirname, `../../public/rogue-agent/assets/svg/${name}.svg`),
				"utf8",
			);
			expect(FIGURE_SVG[name]).toBe(file);
		}
	});

	it("keeps every frame inside the 1024 artboard, taller than wide", () => {
		for (const name of NAMES) {
			const { x, y, w, h } = FIGURE_FRAME[name];
			expect(x).toBeGreaterThanOrEqual(0);
			expect(y).toBeGreaterThanOrEqual(0);
			expect(x + w).toBeLessThanOrEqual(1024);
			expect(y + h).toBeLessThanOrEqual(1024);
			expect(figureAspectRatio(name)).toBeLessThan(1);
		}
	});

	it("is decorative without a label and named with one", () => {
		act(() => root.render(<RogueFigure figure="hero" size={160} />));
		const box = container.querySelector<HTMLElement>(
			'[data-testid="rogue-figure"]',
		);
		expect(box?.getAttribute("aria-hidden")).toBe("true");
		expect(box?.style.height).toBe("160px");
		expect(box?.querySelector("svg.ra-hero")).not.toBeNull();
		act(() =>
			root.render(<RogueFigure figure="hero" label="Rogue Agent" size={160} />),
		);
		const named = container.querySelector('[data-testid="rogue-figure"]');
		expect(named?.getAttribute("role")).toBe("img");
	});

	it("adds ra-enter and ra-leave to the art root only when asked", () => {
		act(() => root.render(<RogueFigure figure="away" />));
		const svg = () => container.querySelector("svg");
		expect(svg()?.classList.contains("ra-enter")).toBe(false);
		act(() => root.render(<RogueFigure enter figure="away" />));
		expect(svg()?.classList.contains("ra-away")).toBe(true);
		expect(svg()?.classList.contains("ra-enter")).toBe(true);
		act(() => root.render(<RogueFigure figure="signoff" leaving />));
		expect(svg()?.classList.contains("ra-leave")).toBe(true);
	});
});
