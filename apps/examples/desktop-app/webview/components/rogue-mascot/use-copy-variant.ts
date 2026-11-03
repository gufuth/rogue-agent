"use client";

import { useState } from "react";
import {
	type CopyPair,
	chooseVariant,
	type MatrixSlot,
	variantPair,
} from "@/lib/copy-matrix";
import { useCharacterLines } from "./environment";

/**
 * The wording for a static screen (an empty state, the About supporting
 * line): the least-used wording of the slot, chosen once when the screen
 * mounts and kept while it is open. The canonical wording when "Occasional
 * character lines" is off.
 */
export function useMountVariant(slot: MatrixSlot): CopyPair {
	const characterLines = useCharacterLines();
	const [index] = useState(() => (characterLines ? chooseVariant(slot) : 0));
	return variantPair(slot, characterLines ? index : 0);
}
