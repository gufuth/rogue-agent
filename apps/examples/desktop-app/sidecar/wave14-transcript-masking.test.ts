// Wave 14, items 1 and 6: the saved transcript is masked whole (a key cut
// across two messages included), and a history file with the wrong shape is
// reported as damaged instead of being read as an empty chat.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let root = "";
const saved: Record<string, string | undefined> = {};
const KEYS = [
	"CLINE_SESSION_DATA_DIR",
	"CLINE_DIR",
	"CLINE_KANBAN_DATA_DIR",
	"HOME",
	"USERPROFILE",
];
const KEY = "sk-or-" + "v1-abcdef1234567890abcdef1234567890";

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rogue-w14-mask-"));
	for (const key of KEYS) saved[key] = process.env[key];
	delete process.env.CLINE_KANBAN_DATA_DIR;
	delete process.env.CLINE_SESSION_DATA_DIR;
	process.env.CLINE_DIR = join(root, "cline");
	process.env.HOME = join(root, "home");
	process.env.USERPROFILE = join(root, "home");
	mkdirSync(join(root, "home"), { recursive: true });
});
afterEach(() => {
	vi.resetModules();
	for (const key of KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	rmSync(root, { recursive: true, force: true });
});

describe("transcript masking (item 1)", () => {
	it("a whole key in a message never reaches the file", async () => {
		const { persistSessionMessages } = await import("./session-data/messages");
		const { sharedSessionMessagesPath } = await import("./paths");
		persistSessionMessages("m1", [
			{ role: "user", content: `my key is ${KEY} ok` },
			{ role: "assistant", content: [{ type: "text", text: `got ${KEY}` }] },
		]);
		const text = readFileSync(sharedSessionMessagesPath("m1"), "utf8");
		expect(text).not.toContain("abcdef1234567890");
		expect(text).toContain("[REDACTED]");
		expect(text).toContain("my key is");
	});

	it("a key split across two messages is masked in both halves", async () => {
		const { persistSessionMessages } = await import("./session-data/messages");
		const { sharedSessionMessagesPath } = await import("./paths");
		const cut = 18;
		persistSessionMessages("m2", [
			{ role: "assistant", content: `part one ${KEY.slice(0, cut)}` },
			{ role: "assistant", content: `${KEY.slice(cut)} part two` },
		]);
		const text = readFileSync(sharedSessionMessagesPath("m2"), "utf8");
		expect(text).not.toContain("abcdef1234567890");
		expect(text).not.toContain(KEY.slice(cut));
		expect(text).toContain("part one");
		expect(text).toContain("part two");
	});

	it("text with no secret is saved unchanged", async () => {
		const { persistSessionMessages, readPersistedChatMessages } = await import(
			"./session-data/messages"
		);
		const messages = [
			{ role: "user", content: "hello there" },
			{ role: "assistant", content: [{ type: "text", text: "hi" }] },
		];
		persistSessionMessages("m3", messages);
		expect(readPersistedChatMessages("m3")).toEqual(messages);
	});
});

describe("history with a bad shape is damaged (item 6)", () => {
	async function writeHistory(id: string, body: string) {
		const { sharedSessionMessagesPath } = await import("./paths");
		const path = sharedSessionMessagesPath(id);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, body);
		return path;
	}

	for (const [label, body] of [
		["an empty object", "{}"],
		["messages as a string", '{"messages":"x"}'],
		["an array with a non-message entry", '[{"role":"user","content":"a"}, 5]'],
	] as const) {
		it(`${label} is corrupt and the file is kept`, async () => {
			const path = await writeHistory("bad", body);
			const {
				inspectPersistedChatMessages,
				readChatHistoryForResume,
				HistoryUnreadableError,
			} = await import("./session-data/messages");
			expect(inspectPersistedChatMessages("bad").status).toBe("corrupt");
			expect(() => readChatHistoryForResume("bad")).toThrow(
				HistoryUnreadableError,
			);
			expect(existsSync(path)).toBe(false);
			const kept = readdirSync(dirname(path)).filter((n) =>
				n.includes(".corrupt-"),
			);
			expect(kept).toHaveLength(1);
			expect(readFileSync(join(dirname(path), kept[0] as string), "utf8")).toBe(
				body,
			);
		});
	}

	it("a normal history is still read", async () => {
		await writeHistory(
			"good",
			'{"messages":[{"role":"user","content":"a"}],"ts":1}',
		);
		const { inspectPersistedChatMessages } = await import(
			"./session-data/messages"
		);
		expect(inspectPersistedChatMessages("good").status).toBe("ok");
	});
});
