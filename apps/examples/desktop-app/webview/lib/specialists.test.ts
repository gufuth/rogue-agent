import { describe, expect, it } from "vitest";
import {
	activeSpecialist,
	createSpecialistsStore,
	parseSpecialists,
	rulesWithSpecialist,
	SPECIALISTS_SLOT,
} from "./specialists";

const memory = () => {
	const data = new Map<string, string>();
	return {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
	};
};

describe("specialists", () => {
	it("saves, reloads and keeps the active one", () => {
		const storage = memory();
		const store = createSpecialistsStore(storage);
		store.set({
			specialists: [{ id: "a", name: "Reviewer", instructions: "Be blunt." }],
			activeId: "a",
		});
		const again = createSpecialistsStore(storage).get();
		expect(again.specialists).toHaveLength(1);
		expect(activeSpecialist(again)?.name).toBe("Reviewer");
	});
	it("drops bad entries and an active id that no longer exists", () => {
		const state = parseSpecialists(
			JSON.stringify({
				specialists: [
					{ id: "a", name: " ", instructions: "x" },
					{ id: "b", name: "Ok", instructions: "" },
				],
				activeId: "a",
			}),
		);
		expect(state.specialists.map((s) => s.id)).toEqual(["b"]);
		expect(state.activeId).toBeNull();
		expect(parseSpecialists("not json").specialists).toEqual([]);
	});
	it("adds the instructions to the session rules", () => {
		const s = { id: "a", name: "Reviewer", instructions: "Be blunt." };
		expect(rulesWithSpecialist(undefined, s)).toBe(
			"Specialist: Reviewer\nBe blunt.",
		);
		expect(rulesWithSpecialist("Use tabs.", s)).toBe(
			"Use tabs.\n\nSpecialist: Reviewer\nBe blunt.",
		);
		expect(rulesWithSpecialist("Use tabs.", null)).toBe("Use tabs.");
		expect(rulesWithSpecialist("Use tabs.", { ...s, instructions: "  " })).toBe(
			"Use tabs.",
		);
	});
	it("notifies listeners on change", () => {
		const store = createSpecialistsStore(memory());
		let n = 0;
		store.subscribe(() => {
			n += 1;
		});
		store.set({ specialists: [], activeId: null });
		expect(n).toBe(1);
		expect(SPECIALISTS_SLOT).toContain("specialists");
	});
});
