import { describe, expect, it } from "vitest";
import { addRecipe, loadRecipes, removeRecipe } from "@/lib/recipes";

function memoryStorage() {
	const data = new Map<string, string>();
	return {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
	};
}

describe("recipes", () => {
	it("saves, reloads and removes", () => {
		const store = memoryStorage();
		let list = addRecipe(
			[],
			{ name: "Fix tests", prompt: "Run tests and fix failures." },
			store,
			() => "a",
		);
		expect(loadRecipes(store)).toEqual(list);
		list = removeRecipe(list, "a", store);
		expect(loadRecipes(store)).toEqual([]);
	});
	it("replaces a recipe with the same name instead of duplicating it", () => {
		const store = memoryStorage();
		let list = addRecipe([], { name: "Review", prompt: "one" }, store, () => "a");
		list = addRecipe(list, { name: "review", prompt: "two" }, store, () => "b");
		expect(list).toEqual([{ id: "b", name: "review", prompt: "two" }]);
	});
	it("ignores empty input and bad stored data", () => {
		const store = memoryStorage();
		expect(addRecipe([], { name: " ", prompt: "x" }, store)).toEqual([]);
		store.setItem("rogue.recipes.v1", "not json");
		expect(loadRecipes(store)).toEqual([]);
	});
});
