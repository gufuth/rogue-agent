// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WALKAWAY_SVG } from "./mascot-svgs.generated";
import { RogueWalkaway, WALKAWAY_FRAME } from "./rogue-walkaway";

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

describe("RogueWalkaway", () => {
	it("ships the art file verbatim", () => {
		const file = readFileSync(
			join(
				__dirname,
				"../../public/rogue-agent/assets/svg/walkaway.svg",
			),
			"utf8",
		);
		expect(WALKAWAY_SVG).toBe(file);
	});

	it("keeps its frame inside the 1024 artboard", () => {
		const { x, y, w, h } = WALKAWAY_FRAME;
		expect(x).toBeGreaterThanOrEqual(0);
		expect(y).toBeGreaterThanOrEqual(0);
		expect(x + w).toBeLessThanOrEqual(1024);
		expect(y + h).toBeLessThanOrEqual(1024);
		expect(h).toBeGreaterThan(w);
	});

	it("is decorative without a label and named with one", () => {
		act(() => root.render(<RogueWalkaway size={128} />));
		const box = container.querySelector<HTMLElement>(
			'[data-testid="rogue-walkaway"]',
		);
		expect(box?.getAttribute("aria-hidden")).toBe("true");
		expect(box?.style.height).toBe("128px");
		expect(box?.querySelector("svg.ra-walkaway")).not.toBeNull();

		act(() =>
			root.render(<RogueWalkaway label="Rogue Agent walking away" size={128} />),
		);
		const named = container.querySelector('[data-testid="rogue-walkaway"]');
		expect(named?.getAttribute("role")).toBe("img");
		expect(named?.getAttribute("aria-label")).toBe("Rogue Agent walking away");
	});
});
