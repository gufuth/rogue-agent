import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_HUB_ACCENT, HUB_ACCENTS, isHubAccent } from "./theme";

/**
 * T28 regression: the shared @cline/ui palette ships a violet accent
 * (#6e56cf) and a gold warning scale. globals.css re-anchors them. These
 * tests read the real stylesheet, resolve the custom properties for each
 * theme, and check hue and WCAG contrast numerically.
 */
const css = readFileSync(
	join(__dirname, "..", "app", "globals.css"),
	"utf8",
).replace(/\r\n/g, "\n");

function block(selector: string): Record<string, string> {
	// Our palette blocks are the last top-level `:root {` / `.dark {` rules
	// that define --accent-9; the shared theme is imported, not inlined.
	const escaped = selector.replace(".", String.raw`\.`);
	const re = new RegExp(String.raw`(?:^|\n)${escaped} \{([^}]*)\}`, "g");
	let found: Record<string, string> = {};
	for (const m of css.matchAll(re)) {
		if (!m[1].includes("--accent-9")) continue;
		found = {};
		for (const decl of m[1].matchAll(/--([\w-]+):\s*([^;]+);/g)) {
			found[decl[1]] = decl[2].trim();
		}
	}
	return found;
}

const light = block(":root");
const dark = { ...light, ...block(".dark") };

function rgb(hex: string): [number, number, number] {
	const h = hex.replace("#", "");
	return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as [
		number,
		number,
		number,
	];
}
function lum(hex: string): number {
	const [r, g, b] = rgb(hex).map((v) => {
		const c = v / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
	const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}
function hue(hex: string): number {
	const [r, g, b] = rgb(hex).map((v) => v / 255);
	const max = Math.max(r, g, b);
	const d = max - Math.min(r, g, b);
	if (d === 0) return 0;
	const h =
		max === r
			? ((g - b) / d) % 6
			: max === g
				? (b - r) / d + 2
				: (r - g) / d + 4;
	return (h * 60 + 360) % 360;
}
const val = (theme: Record<string, string>, name: string) => {
	const v = theme[name];
	expect(v, `--${name}`).toMatch(/^#[0-9a-f]{6}$/i);
	return v;
};

describe("Rogue Agent blue palette (T28)", () => {
	for (const [name, theme] of [
		["light", light],
		["dark", dark],
	] as const) {
		it(`${name}: accent is blue, never the violet #6e56cf`, () => {
			for (const n of [9, 10, 11, 8]) {
				const h = hue(val(theme, `accent-${n}`));
				expect(h, `accent-${n} hue`).toBeGreaterThan(200);
				expect(h, `accent-${n} hue`).toBeLessThan(230);
			}
			expect(val(theme, "accent-9").toLowerCase()).not.toBe("#6e56cf");
		});
	}

	it("text on the primary fill is at least 4.5:1 in both themes", () => {
		expect(
			contrast(val(light, "accent-9"), val(light, "primary-foreground")),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrast(val(dark, "accent-9"), val(dark, "primary-foreground")),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrast(
				val(light, "brand-violet-surface"),
				val(light, "brand-violet-surface-foreground"),
			),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrast(
				val(dark, "brand-violet-surface"),
				val(dark, "brand-violet-surface-foreground"),
			),
		).toBeGreaterThanOrEqual(4.5);
	});

	it("accent against the page background is at least 3:1; focus ring too", () => {
		expect(contrast(val(light, "accent-9"), "#fcfcfd")).toBeGreaterThanOrEqual(
			3,
		);
		expect(
			contrast(val(dark, "accent-9"), val(dark, "neutral-1")),
		).toBeGreaterThanOrEqual(3);
		expect(contrast(val(light, "accent-8"), "#fcfcfd")).toBeGreaterThanOrEqual(
			3,
		);
		expect(
			contrast(val(dark, "accent-8"), val(dark, "neutral-1")),
		).toBeGreaterThanOrEqual(3);
	});

	it("accent text (accent-11) is at least 4.5:1 on its tint and the page", () => {
		expect(
			contrast(val(light, "accent-11"), val(light, "accent-3")),
		).toBeGreaterThanOrEqual(4.5);
		expect(contrast(val(light, "accent-11"), "#fcfcfd")).toBeGreaterThanOrEqual(
			4.5,
		);
		expect(
			contrast(val(dark, "accent-11"), val(dark, "accent-3")),
		).toBeGreaterThanOrEqual(4.5);
		expect(
			contrast(val(dark, "accent-11"), val(dark, "neutral-1")),
		).toBeGreaterThanOrEqual(4.5);
	});

	it("dark page background is the brand #0f1115", () => {
		expect(val(dark, "neutral-1").toLowerCase()).toBe("#0f1115");
	});

	it("warning scale is orange, not amber or gold", () => {
		for (const theme of [light, dark]) {
			for (const n of [9, 10, 11]) {
				const h = hue(val(theme, `warning-${n}`));
				expect(h, `warning-${n} hue`).toBeLessThan(35);
			}
		}
	});

	it("no violet, purple, magenta or gold hex survives in the overrides", () => {
		for (const theme of [light, dark]) {
			for (const [k, v] of Object.entries(theme)) {
				if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) continue;
				const h = hue(`#${v.slice(1, 7)}`);
				const [r, g, b] = rgb(`#${v.slice(1, 7)}`);
				const saturated = Math.max(r, g, b) - Math.min(r, g, b) > 40;
				if (!saturated || k === "ra-needs-you") continue; // Ian ruled out blue, orange (risk) and violet; teal for "waiting on you" (7 Nov 2026)
				expect(h >= 255 && h <= 345, `${k} ${v} hue ${h}`).toBe(false); // violet to magenta
				expect(h >= 45 && h <= 70, `${k} ${v} hue ${h}`).toBe(false); // amber to gold
			}
		}
	});

	it("tailwind amber/yellow/violet/purple/indigo/fuchsia are remapped away", () => {
		const theme = css.match(/@theme \{([^}]*)\}/)?.[1] ?? "";
		for (const fam of [
			"amber",
			"yellow",
			"violet",
			"purple",
			"indigo",
			"fuchsia",
		]) {
			const m = theme.match(
				new RegExp(String.raw`--color-${fam}-500:\s*oklch\(([^)]*)\)`),
			);
			expect(m, fam).not.toBeNull();
			const hueDeg = Number((m?.[1] ?? "").trim().split(/\s+/)[2]);
			if (fam === "amber" || fam === "yellow") {
				expect(hueDeg).toBeLessThan(60); // orange, not 85 (amber) or 100 (yellow)
			} else {
				expect(hueDeg).toBeGreaterThan(240);
				expect(hueDeg).toBeLessThan(270); // blue, not 293 (violet)
			}
		}
	});

	it("the accent picker has no violet and defaults to blue", () => {
		expect(DEFAULT_HUB_ACCENT).toBe("blue");
		expect(HUB_ACCENTS).not.toContain("violet");
		expect(isHubAccent("violet")).toBe(false);
	});
});
