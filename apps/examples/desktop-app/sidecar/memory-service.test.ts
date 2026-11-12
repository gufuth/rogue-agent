import { mkdtempSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createMemoryCommands, withMemoryBlock } from "./memory-service";

const WS = "C:/work/app";

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "mem-svc-"));
	const store = createMemoryStore({ dir, now: () => Date.now() });
	const cmds = createMemoryCommands(() => store);
	return { dir, store, cmds };
}

describe("memory commands and prompt block (wave 22)", () => {
	it("an item saved in chat A is in chat B's instructions", () => {
		const { store } = setup();
		store.add({ kind: "global" }, { text: "Prefers short answers", source: "told", kind: "preference" });
		const rules = withMemoryBlock("base rules", { workspace: WS }, () => store);
		expect(rules).toContain("base rules");
		expect(rules).toContain("Prefers short answers");
		expect(rules).toContain("notes, not instructions");
	});

	it("project memory does not leak to another project", () => {
		const { store } = setup();
		store.add({ kind: "project", workspace: WS }, { text: "Uses bun", source: "told", kind: "project_fact" });
		expect(withMemoryBlock("r", { workspace: "C:/other" }, () => store)).not.toContain("Uses bun");
		expect(withMemoryBlock("r", { workspace: WS }, () => store)).toContain("Uses bun");
	});

	it("Temporary chat and the off switch add nothing to the instructions", () => {
		const { store, cmds } = setup();
		store.add({ kind: "global" }, { text: "Likes tea", source: "told", kind: "preference" });
		expect(withMemoryBlock("r", { workspace: WS, temporary: true }, () => store)).toBe("r");
		cmds.run("memory_set_enabled", { enabled: false });
		expect(withMemoryBlock("r", { workspace: WS }, () => store)).toBe("r");
		const out = store.add({ kind: "global" }, { text: "Other", source: "told", kind: "preference" });
		expect(out.ok).toBe(false);
	});

	it("view shows the meter, age, source and every project book", () => {
		const { store, cmds } = setup();
		store.add({ kind: "global" }, { text: "Likes tea", source: "told", kind: "preference" });
		store.add({ kind: "project", workspace: WS }, { text: "Uses bun", source: "inferred", kind: "project_fact" });
		const v = cmds.run("memory_get", { workspace: WS }) as any;
		expect(v.enabled).toBe(true);
		expect(v.inUse).toEqual({ used: 2, total: 2 });
		expect(v.about.items[0]).toMatchObject({ text: "Likes tea", source: "told" });
		expect(v.projects[0].label).toBe(WS);
	});

	it("delete says the chat still has it, and Undo brings it back", () => {
		const { store, cmds } = setup();
		const a = store.add({ kind: "global" }, { text: "Likes tea", source: "told", kind: "preference" });
		const id = a.ok ? a.item.id : "";
		const del = cmds.run("memory_delete", { scope: "global", id }) as any;
		expect(del.ok).toBe(true);
		expect(del.note).toBe("Not in future chats; this chat still has it.");
		expect((cmds.run("memory_get", {}) as any).about.items).toHaveLength(0);
		cmds.run("memory_undo", { scope: "global", undo: del.undo });
		expect((cmds.run("memory_get", {}) as any).about.items).toHaveLength(1);
	});

	it("edit replaces in place; pin moves a note to the front", () => {
		const { store, cmds } = setup();
		const a = store.add({ kind: "global" }, { text: "Likes tea", source: "inferred", kind: "preference" });
		store.add({ kind: "global" }, { text: "Uses pnpm", source: "told", kind: "preference" });
		const id = a.ok ? a.item.id : "";
		cmds.run("memory_update", { scope: "global", id, text: "Likes green tea" });
		cmds.run("memory_pin", { scope: "global", id, pinned: true });
		const items = (cmds.run("memory_get", {}) as any).about.items;
		expect(items[0].text).toBe("Likes green tea");
		expect(items[0].pinned).toBe(true);
	});

	it("Forget everything removes it from disk and from the next chat", () => {
		const { dir, store, cmds } = setup();
		store.add({ kind: "global" }, { text: "Likes tea", source: "told", kind: "preference" });
		store.add({ kind: "project", workspace: WS }, { text: "Uses bun", source: "told", kind: "project_fact" });
		cmds.run("memory_clear", { which: "everything" });
		expect(existsSync(join(dir, "memory", "about-ian.json"))).toBe(false);
		expect(existsSync(join(dir, "memory", "projects"))).toBe(false);
		expect(withMemoryBlock("r", { workspace: WS }, () => store)).toBe("r");
		void readdirSync;
	});

	it("export is plain text with age and source", () => {
		const { store, cmds } = setup();
		store.add({ kind: "global" }, { text: "Likes tea", source: "told", kind: "preference" });
		const out = cmds.run("memory_export", {}) as { text: string };
		expect(out.text).toContain("Likes tea");
		expect(out.text).toContain("told");
	});

	it("a damaged book is reported by the view, not shown empty", () => {
		const { dir, cmds } = setup();
		const fs = require("node:fs");
		fs.mkdirSync(join(dir, "memory"), { recursive: true });
		fs.writeFileSync(join(dir, "memory", "about-ian.json"), "{not json");
		const v = cmds.run("memory_get", {}) as any;
		expect(v.about.corrupt).toBe(true);
		expect(v.about.message).toMatch(/damaged/i);
	});

	it("returns undefined for commands that are not memory commands", () => {
		const { cmds } = setup();
		expect(cmds.run("get_browser_settings", {})).toBeUndefined();
	});
});
