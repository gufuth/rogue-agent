import { describe, expect, it } from "vitest";
import { routeChangeNotes, routeNotesForBubbles } from "./route-notes";

const reply = (id: string, modelId?: string, servedBy?: string) => ({
	id,
	role: "assistant" as const,
	meta: { modelId, servedBy },
});

describe("routeChangeNotes", () => {
	it("says nothing while the route stays the same", () => {
		expect(
			routeChangeNotes([reply("a", "m1", "p1"), reply("b", "m1", "p1")]),
		).toEqual([]);
	});

	it("names a model change in one line", () => {
		const notes = routeChangeNotes([reply("a", "m1"), reply("b", "m2")]);
		expect(notes).toHaveLength(1);
		expect(notes[0]?.messageId).toBe("b");
		expect(notes[0]?.text).toBe(
			"The route changed: this reply came from m2 (earlier replies came from m1).",
		);
	});

	it("names a quiet change of upstream provider on the same model", () => {
		const notes = routeChangeNotes([
			reply("a", "m1", "DeepInfra"),
			reply("b", "m1", "Fireworks"),
		]);
		expect(notes[0]?.text).toBe(
			"The route changed: Fireworks served this reply, not DeepInfra. Same model.",
		);
	});

	it("does not guess when a reply has no route information", () => {
		expect(
			routeChangeNotes([reply("a", "m1", "p1"), reply("b"), reply("c", "m1", "p1")]),
		).toEqual([]);
	});

	it("uses friendly names when given", () => {
		const notes = routeChangeNotes([reply("a", "m1"), reply("b", "m2")], (id) =>
			id.toUpperCase(),
		);
		expect(notes[0]?.text).toContain("M2");
	});
});

describe("routeNotesForBubbles", () => {
	it("moves a note from a folded reply to the next visible reply", () => {
		const messages = [reply("a", "m1"), reply("b", "m2"), reply("c", "m2")];
		const map = routeNotesForBubbles(messages, ["a", "c"]);
		expect([...map.keys()]).toEqual(["c"]);
	});

	it("keeps the note on its own reply when that reply is visible", () => {
		const messages = [reply("a", "m1"), reply("b", "m2")];
		expect([...routeNotesForBubbles(messages, ["a", "b"]).keys()]).toEqual(["b"]);
	});
});
