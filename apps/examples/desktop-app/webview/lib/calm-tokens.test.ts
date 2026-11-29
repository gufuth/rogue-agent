import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const css = readFileSync(join(root, "app", "calm-tokens.css"), "utf8").replace(/\r\n/g, "\n");

function themeBlock(selector: string): Record<string, string> {
	const re = new RegExp(`(?:^|\n)${selector.replace(".", "\.")} \{([^}]*)\}`);
	const m = css.match(re);
	const out: Record<string, string> = {};
	for (const d of (m?.[1] ?? "").matchAll(/--calm-([\w-]+):\s*oklch\(([^)]+)\);/g)) {
		out[d[1]] = d[2];
	}
	return out;
}

function toLinear(oklch: string): [number, number, number] {
	const [l, c, h] = oklch.split(/\s+/).map(Number);
	const a = c * Math.cos((h * Math.PI) / 180);
	const b = c * Math.sin((h * Math.PI) / 180);
	const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
	const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
	const s_ = l - 0.0894841775 * a - 1.291485548 * b;
	const [L, M, S] = [l_ ** 3, m_ ** 3, s_ ** 3];
	const rgb = [
		4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
		-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
		-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
	];
	return rgb.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number];
}
const lum = (oklch: string) => {
	const [r, g, b] = toLinear(oklch);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
	const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
};

const light = themeBlock(":root");
const dark = themeBlock(".dark");
const TEXT = ["t1", "t2", "t3", "live", "ask", "done", "fail", "think"];
const SURFACES = ["s0", "s1", "s2"];
const JOBS = ["live", "ask", "done", "fail", "think"];

describe("calm colour tokens", () => {
	for (const [name, theme] of [
		["light", light],
		["dark", dark],
	] as const) {
		it(`${name}: every token in the spec exists`, () => {
			for (const k of [...SURFACES, "line", ...TEXT]) expect(theme[k], k).toBeTruthy();
		});
		it(`${name}: every text and accent colour is at least 4.5:1 on all three surfaces`, () => {
			for (const t of TEXT) {
				for (const s of SURFACES) {
					expect(contrast(theme[t], theme[s]), `${t} on ${s}`).toBeGreaterThanOrEqual(4.5);
				}
			}
		});
	}

	it("dark theme matches the unified Rogue Agent values", () => {
		expect(dark.s0).toBe("0.177 0.009 260");
		expect(dark.live).toBe("0.74 0.13 245");
		expect(dark.ask).toBe("0.8 0.11 182");
		expect(dark.done).toBe("0.78 0.13 155");
		expect(dark.fail).toBe("0.75 0.16 48");
		expect(dark.think).toBe("0.72 0.04 235");
	});

	it("forbids violet (275..345) and amber/gold (65..105) hues in both themes", () => {
		for (const [name, theme] of [
			["light", light],
			["dark", dark],
		] as const) {
			for (const job of JOBS) {
				const hueDeg = Number(theme[job].split(/\s+/)[2]);
				expect(hueDeg >= 275 && hueDeg <= 345, `${name}.${job} violet hue ${hueDeg}`).toBe(false);
				expect(hueDeg >= 65 && hueDeg <= 105, `${name}.${job} gold hue ${hueDeg}`).toBe(false);
			}
		}
	});

	it("each job colour is its own hue (no two jobs share a colour)", () => {
		const hues = JOBS.map((j) => Number(dark[j].split(/\s+/)[2]));
		expect(new Set(hues).size).toBe(JOBS.length);
	});
});

describe("screens use only the tokens", () => {
	const files = [
		"components/run-progress-bar.tsx",
		"components/run-end-card.tsx",
		"components/recovered-steps.tsx",
		"components/background-servers-bar.tsx",
		"components/views/chat/messages/tool-message-block.tsx",
		"components/views/chat/messages/work-block.tsx",
	];
	const RAW = /#[0-9a-fA-F]{3,8}\b|\b(?:text|bg|border|ring|fill|stroke)-(?:red|amber|emerald|green|sky|blue|violet|purple|orange|yellow|teal|rose|pink)-\d{2,3}\b|oklch\(|rgb\(|hsl\(/;
	for (const f of files) {
		it(`${f} has no raw colours`, () => {
			const src = readFileSync(join(root, f), "utf8");
			const hit = src.split("\n").findIndex((line) => RAW.test(line));
			expect(hit, `${f} line ${hit + 1}`).toBe(-1);
		});
	}
});
