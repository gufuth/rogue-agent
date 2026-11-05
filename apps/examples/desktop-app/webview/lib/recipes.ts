/** Your own saved prompts: a name and the text, kept on this computer. */
export type Recipe = { id: string; name: string; prompt: string };

export const RECIPES_STORAGE_KEY = "rogue.recipes.v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

export function loadRecipes(
	storage: StorageLike | null = defaultStorage(),
): Recipe[] {
	try {
		const parsed = JSON.parse(storage?.getItem(RECIPES_STORAGE_KEY) ?? "[]");
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(r): r is Recipe =>
				r &&
				typeof r.id === "string" &&
				typeof r.name === "string" &&
				typeof r.prompt === "string",
		);
	} catch {
		return [];
	}
}

function save(recipes: Recipe[], storage: StorageLike | null): Recipe[] {
	try {
		storage?.setItem(RECIPES_STORAGE_KEY, JSON.stringify(recipes));
	} catch {
		// Without storage the list lasts until the dialog closes.
	}
	return recipes;
}

export function addRecipe(
	recipes: Recipe[],
	input: { name: string; prompt: string },
	storage: StorageLike | null = defaultStorage(),
	makeId: () => string = () =>
		`r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
): Recipe[] {
	const name = input.name.trim();
	const prompt = input.prompt.trim();
	if (!name || !prompt) return recipes;
	const kept = recipes.filter(
		(r) => r.name.toLowerCase() !== name.toLowerCase(),
	);
	return save([...kept, { id: makeId(), name, prompt }], storage);
}

export function removeRecipe(
	recipes: Recipe[],
	id: string,
	storage: StorageLike | null = defaultStorage(),
): Recipe[] {
	return save(
		recipes.filter((r) => r.id !== id),
		storage,
	);
}
