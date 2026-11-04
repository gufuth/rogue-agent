/**
 * Named specialists: saved instructions you can switch on for new tasks
 * ("Reviewer", "Docs writer"). One may be active; its instructions are added
 * to the session rules when a task starts. Stored in localStorage like the
 * routing settings.
 */
export type Specialist = { id: string; name: string; instructions: string };
export type SpecialistsState = {
	specialists: Specialist[];
	activeId: string | null;
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;
export const SPECIALISTS_SLOT = "rogue.specialists.v1";
const EMPTY: SpecialistsState = { specialists: [], activeId: null };

export function parseSpecialists(raw: string | null): SpecialistsState {
	if (!raw) return EMPTY;
	try {
		const p = JSON.parse(raw) as Partial<SpecialistsState>;
		const list = Array.isArray(p.specialists)
			? p.specialists.filter(
					(s): s is Specialist =>
						!!s &&
						typeof s.id === "string" &&
						typeof s.name === "string" &&
						s.name.trim() !== "" &&
						typeof s.instructions === "string",
				)
			: [];
		const activeId =
			typeof p.activeId === "string" && list.some((s) => s.id === p.activeId)
				? p.activeId
				: null;
		return { specialists: list, activeId };
	} catch {
		return EMPTY;
	}
}

export function createSpecialistsStore(storage: StorageLike | null) {
	let current: SpecialistsState | null = null;
	const listeners = new Set<() => void>();
	const read = () => {
		try {
			return parseSpecialists(storage?.getItem(SPECIALISTS_SLOT) ?? null);
		} catch {
			return EMPTY;
		}
	};
	return {
		get(): SpecialistsState {
			if (!current) current = read();
			return current;
		},
		set(next: SpecialistsState): void {
			current = parseSpecialists(JSON.stringify(next));
			try {
				storage?.setItem(SPECIALISTS_SLOT, JSON.stringify(current));
			} catch {
				// Storage blocked: the choice still holds for this window.
			}
			for (const listener of listeners) listener();
		},
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		serverSnapshot(): SpecialistsState {
			return EMPTY;
		},
	};
}

export function activeSpecialist(state: SpecialistsState): Specialist | null {
	return state.specialists.find((s) => s.id === state.activeId) ?? null;
}

/** The session rules with the active specialist's instructions added. */
export function rulesWithSpecialist(
	rules: string | undefined,
	specialist: Specialist | null,
): string | undefined {
	const extra = specialist?.instructions.trim();
	if (!specialist || !extra) return rules;
	const block = `Specialist: ${specialist.name}\n${extra}`;
	return rules?.trim() ? `${rules.trim()}\n\n${block}` : block;
}

export function newSpecialistId(): string {
	return `sp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function browserStorage(): StorageLike | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

export const specialistsStore = createSpecialistsStore(browserStorage());
