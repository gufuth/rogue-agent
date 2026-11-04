import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const lin = (c: number) => {
	const s = c / 255;
	return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const rgb = (hex: string) =>
	[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const lum = (hex: string) => {
	const [r, g, b] = rgb(hex).map(lin);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const mix = (fg: string, bg: string, a: number) =>
	`#${rgb(fg)
		.map((v, i) =>
			Math.round(a * v + (1 - a) * rgb(bg)[i])
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
const ratio = (a: string, b: string) => {
	const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
};

const BG = "#0f1115";
const MUTED = "#b0b4ba"; // --neutral-11 in the dark palette (ui/theme/palette.css)

describe("grey text on #0f1115", () => {
	it("the muted grey passes AA at every opacity the app allows", () => {
		const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");
		// 100 and 70 pass as is; 60, 50 and 40 are held at 70% by globals.css.
		expect(ratio(mix(MUTED, BG, 1), BG)).toBeGreaterThan(4.5);
		expect(ratio(mix(MUTED, BG, 0.7), BG)).toBeGreaterThan(4.5);
		for (const step of ["60", "50", "40"]) {
			expect(css).toContain(`.dark .text-muted-foreground\\/${step}`);
		}
		expect(css).toMatch(/color-mix\(in srgb, var\(--muted-foreground\) 70%/);
	});
	it("shows why the floor is needed", () => {
		expect(ratio(mix(MUTED, BG, 0.6), BG)).toBeLessThan(4.5);
		expect(ratio(mix(MUTED, BG, 0.4), BG)).toBeLessThan(3);
	});
});
