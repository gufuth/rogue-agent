import { describe, expect, it } from "vitest";
import { buildPaletteActions, isPaletteShortcut } from "./palette-actions";
import {
	CUSTOMIZATION_SECTION_LABELS,
	CUSTOMIZATION_SECTIONS,
	SETTINGS_SECTIONS,
} from "../components/views/settings/sections";

describe("palette actions", () => {
	const actions = buildPaletteActions({
		settingsSections: SETTINGS_SECTIONS,
		customizationSections: CUSTOMIZATION_SECTIONS,
		customizationLabels: CUSTOMIZATION_SECTION_LABELS,
	});
	it("lists every visible settings section exactly once", () => {
		for (const s of [...SETTINGS_SECTIONS, ...CUSTOMIZATION_SECTIONS]) {
			expect(actions.filter((a) => a.id === `settings:${s}`)).toHaveLength(1);
		}
		expect(new Set(actions.map((a) => a.id)).size).toBe(actions.length);
	});
	it("never offers a hidden section", () => {
		expect(actions.some((a) => a.id === "settings:Account")).toBe(false);
	});
	it("includes the core actions", () => {
		expect(actions.map((a) => a.id)).toEqual(
			expect.arrayContaining(["new-task", "search-history", "view:sessions"]),
		);
	});
	it("offers the project tools", () => {
		expect(actions.map((a) => a.id)).toEqual(
			expect.arrayContaining(["tool:notes", "tool:recipes", "tool:trust", "tool:privacy"]),
		);
	});
	it("opens on Ctrl+K only", () => {
		const base = { key: "k", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
		expect(isPaletteShortcut(base)).toBe(true);
		expect(isPaletteShortcut({ ...base, shiftKey: true })).toBe(false);
		expect(isPaletteShortcut({ ...base, ctrlKey: false })).toBe(false);
	});
});
