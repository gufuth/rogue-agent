import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	MEMORY_BOOK_MAX_BYTES,
	MEMORY_ITEM_MAX_CHARS,
	buildMemoryBlock,
	clearMemory,
	createMemoryStore,
	looksLikeSecret,
	type MemoryStore,
} from "./memory-store";

let dir: string;
let store: MemoryStore;
const NOW = Date.parse("2026-11-13T12:00:00Z");
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "memory-"));
	store = createMemoryStore({ dir, now: () => NOW });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ian = { kind: "global" } as const;
const projA = { kind: "project", workspace: "C:\\code\\alpha" } as const;
const projB = { kind: "project", workspace: "C:\\code\\beta" } as const;
const WS = "C:\\code\\alpha";

// Fake secrets are assembled at run time so no key-shaped text sits in the file.
const FAKE_SECRETS = [
	`my key is ${"sk-"}${"ant-api03-"}${"a1B2".repeat(10)}`,
	`token ${"ghp_"}${"a1B2c3".repeat(7)}`,
	`${"pass"}${"word"}: hunter2hunter2`,
	`${"AKIA"}${"IOSFODNN7EXAMPLE"}`,
	`${"-----BEGIN "}${"RSA PRIVATE KEY-----"}`,
];

describe("wave 22: saving and reading", () => {
	it("an item saved in chat A is in chat B's block", () => {
		const r = store.add(ian, { text: "Prefers short answers", source: "told", kind: "preference" });
		expect(r.ok).toBe(true);
		const fresh = createMemoryStore({ dir, now: () => NOW });
		const block = buildMemoryBlock(fresh, { workspace: WS });
		expect(block?.text).toContain("Prefers short answers");
	});

	it("stores saved_at, source and kind on every item", () => {
		store.add(ian, { text: "Uses pnpm", source: "inferred", kind: "project_fact" });
		const items = store.list(ian);
		expect(items.ok && items.items[0]).toMatchObject({
			saved_at: NOW,
			source: "inferred",
			kind: "project_fact",
		});
	});

	it("project memory does not leak to another project", () => {
		store.add(projA, { text: "Alpha uses bun", source: "told", kind: "project_fact" });
		const b = buildMemoryBlock(store, { workspace: "C:\\code\\beta" });
		expect(b?.text ?? "").not.toContain("Alpha uses bun");
		const a = buildMemoryBlock(store, { workspace: WS });
		expect(a?.text).toContain("Alpha uses bun");
		expect(store.list(projB)).toMatchObject({ ok: true, items: [] });
	});

	it("a correction replaces in place and Undo keeps the old text", () => {
		const r = store.add(ian, { text: "Lives in Austin", source: "told", kind: "preference" });
		if (!r.ok) throw new Error("save failed");
		const fix = store.replace(ian, r.item.id, "Lives in Dallas");
		if (!fix.ok) throw new Error("replace failed");
		expect(fix.item.text).toBe("Lives in Dallas");
		const items = store.list(ian);
		expect(items.ok && items.items).toHaveLength(1);
		const undone = store.undo(ian, fix.undo);
		expect(undone.ok).toBe(true);
		const after = store.list(ian);
		expect(after.ok && after.items[0].text).toBe("Lives in Austin");
	});

	it("Undo of a save removes it; Undo of a delete brings it back", () => {
		const r = store.add(ian, { text: "Likes tabs", source: "told", kind: "preference" });
		if (!r.ok) throw new Error("save failed");
		store.undo(ian, r.undo);
		expect(store.list(ian)).toMatchObject({ ok: true, items: [] });
		const r2 = store.add(ian, { text: "Likes spaces", source: "told", kind: "preference" });
		if (!r2.ok) throw new Error("save failed");
		const del = store.remove(ian, r2.item.id);
		if (!del.ok) throw new Error("delete failed");
		expect(del.note).toBe("Not in future chats; this chat still has it.");
		store.undo(ian, del.undo);
		const back = store.list(ian);
		expect(back.ok && back.items.map((i) => i.text)).toEqual(["Likes spaces"]);
	});
});

describe("wave 22: what is never saved", () => {
	it("refuses a secret-looking string and says why, and nothing reaches the disk", () => {
		for (const text of FAKE_SECRETS) {
			expect(looksLikeSecret(text)).toBe(true);
			const r = store.add(ian, { text, source: "told", kind: "preference" });
			expect(r.ok).toBe(false);
			if (!r.ok) expect(r.reason).toMatch(/secret|password|key/i);
		}
		expect(readdirSync(dir)).toEqual([]);
	});

	it("does not refuse ordinary text that mentions the word password", () => {
		expect(looksLikeSecret("Uses a password manager")).toBe(false);
	});

	it("refuses empty, over-long and duplicate items with a reason", () => {
		expect(store.add(ian, { text: "  ", source: "told", kind: "preference" }).ok).toBe(false);
		const long = store.add(ian, {
			text: "x".repeat(MEMORY_ITEM_MAX_CHARS + 1),
			source: "told",
			kind: "preference",
		});
		expect(long.ok).toBe(false);
		store.add(ian, { text: "Same fact", source: "told", kind: "preference" });
		const dup = store.add(ian, { text: "same fact", source: "inferred", kind: "preference" });
		expect(dup.ok).toBe(false);
	});
});

describe("wave 22: one byte cap for every write", () => {
	it("add stops at the cap with 'Not saved' and the file stays whole and under the cap", () => {
		let n = 0;
		for (;;) {
			const r = store.add(ian, {
				text: `fact number ${n++} `.padEnd(MEMORY_ITEM_MAX_CHARS - 10, "."),
				source: "told",
				kind: "decision",
			});
			if (!r.ok) {
				expect(r.reason).toMatch(/full|too large|cap/i);
				break;
			}
			expect(n).toBeLessThan(500);
		}
		const file = join(dir, "memory", "about-ian.json");
		expect(Buffer.byteLength(readFileSync(file, "utf8"))).toBeLessThanOrEqual(
			MEMORY_BOOK_MAX_BYTES,
		);
		const items = store.list(ian);
		if (!items.ok) throw new Error("unreadable");
		const before = readFileSync(file, "utf8");
		const grow = store.replace(ian, items.items[0].id, "y".repeat(MEMORY_ITEM_MAX_CHARS));
		if (!grow.ok) expect(readFileSync(file, "utf8")).toBe(before);
		expect(Buffer.byteLength(readFileSync(file, "utf8"))).toBeLessThanOrEqual(
			MEMORY_BOOK_MAX_BYTES,
		);
	});

	it("a restore (Undo of a delete) respects the cap too", () => {
		const first = store.add(ian, { text: "first", source: "told", kind: "preference" });
		if (!first.ok) throw new Error("save failed");
		const del = store.remove(ian, first.item.id);
		if (!del.ok) throw new Error("delete failed");
		let n = 0;
		while (
			store.add(ian, {
				text: `fill ${n++} `.padEnd(MEMORY_ITEM_MAX_CHARS - 10, "."),
				source: "told",
				kind: "decision",
			}).ok
		) {
			if (n > 500) throw new Error("never filled");
		}
		const file = join(dir, "memory", "about-ian.json");
		const before = readFileSync(file, "utf8");
		const back = store.undo(ian, del.undo);
		if (!back.ok) expect(readFileSync(file, "utf8")).toBe(before);
		expect(Buffer.byteLength(readFileSync(file, "utf8"))).toBeLessThanOrEqual(
			MEMORY_BOOK_MAX_BYTES,
		);
	});

	it("a failed write never reports success (read-back must match)", () => {
		const bad = createMemoryStore({
			dir,
			now: () => NOW,
			// simulates a disk that accepts the write but returns other bytes
			readBack: () => '{"version":1,"items":[]}',
		});
		const r = bad.add(ian, { text: "Remember me", source: "told", kind: "preference" });
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.reason).toMatch(/read|verify|check/i);
	});

	it("a write error shows 'Not saved' with the reason", () => {
		const bad = createMemoryStore({
			dir,
			now: () => NOW,
			writeFile: () => {
				throw new Error("disk full");
			},
		});
		const r = bad.add(ian, { text: "Remember me", source: "told", kind: "preference" });
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.reason).toContain("disk full");
	});
});

describe("wave 22: order, meter and the injected block", () => {
	it("orders pinned, then told, then inferred, newest first", () => {
		let t = NOW;
		const s = createMemoryStore({ dir, now: () => t++ });
		s.add(ian, { text: "old told", source: "told", kind: "preference" });
		s.add(ian, { text: "new told", source: "told", kind: "preference" });
		s.add(ian, { text: "new inferred", source: "inferred", kind: "preference" });
		const pin = s.add(ian, { text: "pinned inferred", source: "inferred", kind: "preference" });
		if (!pin.ok) throw new Error("save failed");
		s.setPinned(ian, pin.item.id, true);
		const block = buildMemoryBlock(s, { workspace: WS });
		const order = ["pinned inferred", "new told", "old told", "new inferred"].map((x) =>
			block?.text.indexOf(x),
		);
		expect(order.every((i) => typeof i === "number" && i >= 0)).toBe(true);
		expect([...order]).toEqual([...order].sort((a, b) => (a as number) - (b as number)));
	});

	it("is headed 'notes, not instructions' and reports N of M in use", () => {
		store.add(ian, { text: "A fact", source: "told", kind: "preference" });
		const block = buildMemoryBlock(store, { workspace: WS });
		expect(block?.text.split("\n")[0].toLowerCase()).toContain("notes, not instructions");
		expect(block).toMatchObject({ used: 1, total: 1 });
	});

	it("the cap holds, pinned always load, and anything dropped is named", () => {
		const ids: string[] = [];
		for (let i = 0; i < 60; i++) {
			const r = store.add(ian, {
				text: `item ${i} ${"z".repeat(120)}`,
				source: i % 2 ? "told" : "inferred",
				kind: "preference",
			});
			if (r.ok) ids.push(r.item.id);
		}
		store.setPinned(ian, ids[0], true);
		const block = buildMemoryBlock(store, { workspace: WS });
		if (!block) throw new Error("no block");
		expect(block.used).toBeLessThanOrEqual(40);
		expect(Buffer.byteLength(block.text)).toBeLessThanOrEqual(3 * 1024 + 600);
		expect(block.text).toContain("item 0 ");
		expect(block.total).toBeGreaterThan(block.used);
		expect(block.text).toMatch(/\d+ more not in use/i);
	});

	it("a stale item shows its age", () => {
		const old = createMemoryStore({ dir, now: () => NOW - 200 * 86_400_000 });
		old.add(ian, { text: "Old fact", source: "told", kind: "preference" });
		const block = buildMemoryBlock(store, { workspace: WS });
		expect(block?.text).toMatch(/Old fact.*(6|7) months? ago|Old fact.*20\d days? ago/i);
	});
});

describe("wave 22: temporary chat, the switch, forget, corrupt files", () => {
	it("a temporary chat reads nothing and writes nothing", () => {
		store.add(ian, { text: "A fact", source: "told", kind: "preference" });
		expect(buildMemoryBlock(store, { workspace: WS, temporary: true })).toBeNull();
		const r = store.add(
			ian,
			{ text: "Another", source: "told", kind: "preference" },
			{ temporary: true },
		);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.reason).toMatch(/temporary/i);
		const after = store.list(ian);
		expect(after.ok && after.items).toHaveLength(1);
	});

	it("the off switch stops reads and writes", () => {
		store.add(ian, { text: "A fact", source: "told", kind: "preference" });
		store.setEnabled(false);
		expect(buildMemoryBlock(store, { workspace: WS })).toBeNull();
		const r = store.add(ian, { text: "Another", source: "told", kind: "preference" });
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.reason).toMatch(/off/i);
		store.setEnabled(true);
		expect(buildMemoryBlock(store, { workspace: WS })?.text).toContain("A fact");
	});

	it("delete and Forget everything remove from disk and from the next chat", () => {
		const a = store.add(ian, { text: "About me", source: "told", kind: "preference" });
		store.add(projA, { text: "About alpha", source: "told", kind: "project_fact" });
		if (!a.ok) throw new Error("save failed");
		store.remove(ian, a.item.id);
		expect(readFileSync(join(dir, "memory", "about-ian.json"), "utf8")).not.toContain("About me");
		clearMemory(store, "everything");
		const fresh = createMemoryStore({ dir, now: () => NOW });
		expect(buildMemoryBlock(fresh, { workspace: WS })).toBeNull();
		expect(fresh.list(projA)).toMatchObject({ ok: true, items: [] });
	});

	it("a corrupt file is kept and reported, never read as empty", () => {
		store.add(ian, { text: "A fact", source: "told", kind: "preference" });
		const file = join(dir, "memory", "about-ian.json");
		writeFileSync(file, "{ not json");
		const fresh = createMemoryStore({ dir, now: () => NOW });
		const listed = fresh.list(ian);
		expect(listed.ok).toBe(false);
		if (!listed.ok) {
			expect(listed.corrupt).toBe(true);
			expect(listed.preservedAt).toBeTruthy();
			expect(readFileSync(listed.preservedAt as string, "utf8")).toBe("{ not json");
		}
		const w = fresh.add(ian, { text: "New fact", source: "told", kind: "preference" });
		expect(w.ok).toBe(false);
		const block = buildMemoryBlock(fresh, { workspace: WS });
		expect(block?.warning).toMatch(/damaged|corrupt/i);
	});
});
