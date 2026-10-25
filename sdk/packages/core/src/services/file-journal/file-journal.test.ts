import * as nodeFs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApplyPatchExecutor } from "../../extensions/tools/executors/apply-patch";
import { createEditorExecutor } from "../../extensions/tools/executors/editor";
import {
	ATOMIC_TEMP_MARKER,
	type AtomicWriteFs,
	atomicWriteFile,
} from "./atomic-write";
import {
	FileChangeJournal,
	filePathKey,
	hashBytes,
	MAX_SNAPSHOT_BYTES,
	resolveFileJournalRoot,
	sessionJournalKey,
} from "./journal";
import { writeFileRecorded } from "./recorded-write";

let work: string;
let journalRoot: string;
let journal: FileChangeJournal;
const SESSION = "sess-1";
const ctx = {
	sessionId: SESSION,
	agentId: "agent-1",
	iteration: 1,
	toolCallId: "call-1",
};

beforeEach(async () => {
	// A plain folder, deliberately not a Git repository.
	work = await nodeFs.mkdtemp(path.join(os.tmpdir(), "rogue-journal-work-"));
	journalRoot = await nodeFs.mkdtemp(
		path.join(os.tmpdir(), "rogue-journal-data-"),
	);
	journal = new FileChangeJournal(journalRoot);
});

afterEach(async () => {
	delete process.env.ROGUE_FILE_JOURNAL_DIR;
	await nodeFs.rm(work, { recursive: true, force: true, maxRetries: 5 });
	await nodeFs.rm(journalRoot, { recursive: true, force: true, maxRetries: 5 });
});

const read = (p: string) => nodeFs.readFile(p, "utf8");
const exists = (p: string) =>
	nodeFs.access(p).then(
		() => true,
		() => false,
	);
const tempLeftovers = async (dir: string) =>
	(await nodeFs.readdir(dir)).filter((n) => n.includes(ATOMIC_TEMP_MARKER));

function write(p: string, content: string | null) {
	return writeFileRecorded({
		path: p,
		content,
		context: ctx,
		tool: "editor",
		journal,
	});
}

describe("atomicWriteFile", () => {
	it("replaces content and leaves no temp file", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "old");
		await atomicWriteFile(file, "new");
		expect(await read(file)).toBe("new");
		expect(await tempLeftovers(work)).toEqual([]);
	});

	it("keeps the original intact when interrupted before the rename", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "original");
		const crashing: AtomicWriteFs = {
			...nodeFs,
			rename: async () => {
				throw Object.assign(new Error("simulated crash"), { code: "EIO" });
			},
		};
		await expect(
			atomicWriteFile(file, "half", { fs: crashing }),
		).rejects.toThrow("simulated crash");
		expect(await read(file)).toBe("original");
		expect(await tempLeftovers(work)).toEqual([]);
	});

	it("keeps the original intact when the temp write itself fails midway", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "original");
		const crashing: AtomicWriteFs = {
			...nodeFs,
			open: (async (p: string, flags: string) => {
				const handle = await nodeFs.open(p, flags);
				return Object.assign(Object.create(handle), {
					writeFile: async (bytes: Buffer) => {
						await handle.writeFile(bytes.subarray(0, 2));
						throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
					},
					sync: () => handle.sync(),
					close: () => handle.close(),
				});
			}) as AtomicWriteFs["open"],
		};
		await expect(
			atomicWriteFile(file, "much longer content", { fs: crashing }),
		).rejects.toThrow("disk full");
		expect(await read(file)).toBe("original");
		expect(await tempLeftovers(work)).toEqual([]);
	});

	it("a hard crash after the temp write leaves only an inert temp file", async () => {
		// A real process death skips cleanup; model it by never renaming and
		// never unlinking. The target must still hold the old bytes.
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "original");
		let tempPath = "";
		const dying: AtomicWriteFs = {
			...nodeFs,
			rename: async (from) => {
				tempPath = String(from);
				throw Object.assign(new Error("process killed"), { code: "EKILLED" });
			},
			unlink: async () => undefined,
		};
		await expect(atomicWriteFile(file, "new", { fs: dying })).rejects.toThrow();
		expect(await read(file)).toBe("original");
		expect(await read(tempPath)).toBe("new");
	});

	it("retries transient Windows sharing errors on rename", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "old");
		let calls = 0;
		const flaky: AtomicWriteFs = {
			...nodeFs,
			rename: async (a, b) => {
				calls++;
				if (calls < 3) {
					throw Object.assign(new Error("busy"), { code: "EBUSY" });
				}
				return nodeFs.rename(a, b);
			},
		};
		await atomicWriteFile(file, "new", { fs: flaky });
		expect(calls).toBe(3);
		expect(await read(file)).toBe("new");
	});
});

describe("FileChangeJournal in a non-Git folder", () => {
	it("records create, modify and delete as applied with hashes", async () => {
		const file = path.join(work, "notes.txt");
		await write(file, "v1");
		await write(file, "v2");
		await write(file, null);
		const changes = await journal.list(SESSION);
		expect(changes.map((c) => [c.op, c.status])).toEqual([
			["create", "applied"],
			["modify", "applied"],
			["delete", "applied"],
		]);
		expect(changes[1]?.beforeHash).toBe(hashBytes(Buffer.from("v1")));
		expect(changes[1]?.afterHash).toBe(hashBytes(Buffer.from("v2")));
		expect(changes[0]?.toolCallId).toBe("call-1");
		expect(path.isAbsolute(changes[0]?.path ?? "")).toBe(true);
	});

	it("undoes a single change and then the whole task", async () => {
		const a = path.join(work, "a.txt");
		const b = path.join(work, "sub", "b.txt");
		await nodeFs.writeFile(a, "user original");
		await write(a, "agent edit");
		await nodeFs.mkdir(path.dirname(b), { recursive: true });
		await write(b, "new file");

		const [first, second] = await journal.list(SESSION);
		const undoB = await journal.revert(SESSION, second?.id ?? "");
		expect(undoB.result).toBe("reverted");
		expect(await exists(b)).toBe(false);

		await write(b, "again");
		const all = await journal.revertAll(SESSION);
		expect(all.result).toBe("done");
		expect(all.conflicts).toEqual([]);
		expect(await read(a)).toBe("user original");
		expect(await exists(b)).toBe(false);
		const statuses = (await journal.list(SESSION)).map((c) => c.status);
		expect(statuses).toEqual(["reverted", "reverted", "reverted"]);
		expect(first?.op).toBe("modify");
	});

	it("restores a deleted file with its exact bytes, including binary and BOM", async () => {
		const file = path.join(work, "bin.dat");
		const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0xff, 0x0d, 0x0a, 0x80]);
		await nodeFs.writeFile(file, bytes);
		await write(file, null);
		expect(await exists(file)).toBe(false);
		const [change] = await journal.list(SESSION);
		expect((await journal.revert(SESSION, change?.id ?? "")).result).toBe(
			"reverted",
		);
		expect(Buffer.compare(await nodeFs.readFile(file), bytes)).toBe(0);
	});

	it("refuses to undo over a user edit made after the agent's edit, unless forced", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "original");
		await write(file, "agent");
		await nodeFs.writeFile(file, "user typed this after the agent");

		const [view] = await journal.inspect(SESSION);
		expect(view?.diskState).toBe("modified");

		const refused = await journal.revert(SESSION, view?.id ?? "");
		expect(refused).toMatchObject({ result: "conflict", diskState: "modified" });
		expect(await read(file)).toBe("user typed this after the agent");

		const all = await journal.revertAll(SESSION);
		expect(all.result).toBe("conflict");
		expect(all.reverted).toEqual([]);
		expect(await read(file)).toBe("user typed this after the agent");

		const forced = await journal.revert(SESSION, view?.id ?? "", {
			force: true,
		});
		expect(forced).toMatchObject({ result: "reverted", forced: true });
		expect(await read(file)).toBe("original");
		// The user's overwritten text stays recoverable.
		const [after] = await journal.list(SESSION);
		const saved = await journal.readBlob(SESSION, after?.overwrittenHash ?? null);
		expect(saved?.toString("utf8")).toBe("user typed this after the agent");
	});

	it("undo all checks the whole chain first when the user edited between agent edits", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "v0");
		await write(file, "v1-agent");
		await nodeFs.writeFile(file, "v1-user");
		await write(file, "v2-agent");
		const all = await journal.revertAll(SESSION);
		expect(all.result).toBe("conflict");
		expect(all.conflicts).toHaveLength(1);
		// Nothing was written, not even the newest (clean) undo.
		expect(await read(file)).toBe("v2-agent");
	});

	it("blocks undoing an older change while a later agent change to the same file is active", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "v0");
		await write(file, "v1");
		await write(file, "v2");
		const [older, newer] = await journal.inspect(SESSION);
		expect(older?.laterChangeId).toBe(newer?.id);
		const blocked = await journal.revert(SESSION, older?.id ?? "", {
			force: true,
		});
		expect(blocked).toMatchObject({ result: "blocked", laterChangeId: newer?.id });
		expect(await read(file)).toBe("v2");
		await journal.revert(SESSION, newer?.id ?? "");
		await journal.revert(SESSION, older?.id ?? "");
		expect(await read(file)).toBe("v0");
	});

	it("reports already-reverted and unknown ids", async () => {
		const file = path.join(work, "a.txt");
		await write(file, "x");
		const [c] = await journal.list(SESSION);
		await journal.revert(SESSION, c?.id ?? "");
		expect((await journal.revert(SESSION, c?.id ?? "")).result).toBe(
			"already_reverted",
		);
		expect((await journal.revert(SESSION, "nope")).result).toBe("not_found");
	});
});

describe("crash safety", () => {
	it("an intent with no completion is shown as uncertain, not as done (write never happened)", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "before");
		// Journal written, then the process "dies" before applying the change.
		await journal.begin({
			sessionId: SESSION,
			tool: "editor",
			path: file,
			before: Buffer.from("before"),
			after: Buffer.from("after"),
		});
		const reopened = new FileChangeJournal(journalRoot); // fresh process
		const [view] = await reopened.inspect(SESSION);
		expect(view).toMatchObject({
			status: "uncertain",
			uncertainStep: "apply",
			diskState: "matches_before",
		});
		const result = await reopened.revert(SESSION, view?.id ?? "");
		expect(result).toMatchObject({ result: "reverted", noop: true });
		expect(await read(file)).toBe("before");
	});

	it("an interrupted change that did land is uncertain and can still be undone", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "before");
		await journal.begin({
			sessionId: SESSION,
			tool: "editor",
			path: file,
			before: Buffer.from("before"),
			after: Buffer.from("after"),
		});
		await nodeFs.writeFile(file, "after"); // landed, completion record lost
		const reopened = new FileChangeJournal(journalRoot);
		const [view] = await reopened.inspect(SESSION);
		expect(view).toMatchObject({ status: "uncertain", diskState: "matches_after" });
		expect((await reopened.revert(SESSION, view?.id ?? "")).result).toBe(
			"reverted",
		);
		expect(await read(file)).toBe("before");
	});

	it("an interrupted undo is reported as uncertain and can be finished", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "before");
		await write(file, "after");
		const [c] = await journal.list(SESSION);
		const failingFs: AtomicWriteFs = {
			...nodeFs,
			rename: async () => {
				throw Object.assign(new Error("killed"), { code: "EKILLED" });
			},
		};
		const crashing = new FileChangeJournal(journalRoot, { fs: failingFs });
		const failed = await crashing.revert(SESSION, c?.id ?? "");
		expect(failed.result).toBe("failed");
		expect(await read(file)).toBe("after");
		// A failed undo leaves the change active; a retry with a healthy fs works.
		expect((await journal.list(SESSION))[0]?.status).toBe("applied");
		expect((await journal.revert(SESSION, c?.id ?? "")).result).toBe("reverted");

		// Simulate a death between the undo intent and the write by appending
		// a dangling revert_intent by hand.
		await write(file, "third");
		const [, third] = await journal.list(SESSION);
		await nodeFs.appendFile(
			path.join(journal.sessionDir(SESSION), "journal.jsonl"),
			`${JSON.stringify({ type: "revert_intent", id: third?.id, revertId: "r1", at: new Date().toISOString(), forced: false, overwrittenHash: null })}\n`,
		);
		const [, pending] = await journal.list(SESSION);
		expect(pending).toMatchObject({ status: "uncertain", uncertainStep: "revert" });
		expect((await journal.revert(SESSION, third?.id ?? "")).result).toBe(
			"reverted",
		);
		expect(await read(file)).toBe("before");
	});

	it("a failed undo of an unconfirmed change leaves it unconfirmed", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "before");
		await journal.begin({
			sessionId: SESSION,
			tool: "editor",
			path: file,
			before: Buffer.from("before"),
			after: Buffer.from("after"),
		});
		await nodeFs.writeFile(file, "after");
		const [c] = await journal.list(SESSION);
		const failingFs: AtomicWriteFs = {
			...nodeFs,
			rename: async () => {
				throw Object.assign(new Error("locked"), { code: "ENOLCK" });
			},
		};
		const result = await new FileChangeJournal(journalRoot, {
			fs: failingFs,
		}).revert(SESSION, c?.id ?? "");
		expect(result.result).toBe("failed");
		expect((await journal.list(SESSION))[0]).toMatchObject({
			status: "uncertain",
			uncertainStep: "apply",
		});
	});

	it("a failed write is journaled as failed and the file is untouched", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "keep me");
		const fullDisk: AtomicWriteFs = {
			...nodeFs,
			rename: async () => {
				throw Object.assign(new Error("no space"), { code: "ENOSPC" });
			},
		};
		await expect(
			writeFileRecorded({
				path: file,
				content: "new",
				context: ctx,
				tool: "editor",
				journal,
				fs: fullDisk,
			}),
		).rejects.toThrow("no space");
		expect(await read(file)).toBe("keep me");
		const [c] = await journal.list(SESSION);
		expect(c).toMatchObject({ status: "failed", error: "no space" });
	});

	it("refuses the edit when the journal itself cannot be written", async () => {
		const file = path.join(work, "a.txt");
		await nodeFs.writeFile(file, "keep me");
		const blocker = path.join(journalRoot, "blocker");
		await nodeFs.writeFile(blocker, "a file where a directory must go");
		const broken = new FileChangeJournal(blocker);
		await expect(
			writeFileRecorded({
				path: file,
				content: "new",
				context: ctx,
				tool: "editor",
				journal: broken,
			}),
		).rejects.toThrow(/Could not record undo information/);
		expect(await read(file)).toBe("keep me");
	});

	it("skips a torn last journal line", async () => {
		const file = path.join(work, "a.txt");
		await write(file, "x");
		await nodeFs.appendFile(
			path.join(journal.sessionDir(SESSION), "journal.jsonl"),
			'{"type":"intent","id":"torn',
		);
		expect(await journal.list(SESSION)).toHaveLength(1);
	});

	it("a change too large to snapshot is marked not undoable and skipped by undo all", async () => {
		const big = path.join(work, "big.bin");
		const small = path.join(work, "small.txt");
		await nodeFs.writeFile(big, Buffer.alloc(MAX_SNAPSHOT_BYTES + 1, 1));
		await write(big, "shrunk");
		await write(small, "made");
		const [bigChange] = await journal.list(SESSION);
		expect(bigChange?.undoable).toBe(false);
		expect((await journal.revert(SESSION, bigChange?.id ?? "")).result).toBe(
			"not_undoable",
		);
		const all = await journal.revertAll(SESSION);
		expect(all.skipped).toEqual([
			{ path: path.resolve(big), reason: "snapshot_too_large" },
		]);
		expect(await exists(small)).toBe(false);
		expect(await read(big)).toBe("shrunk");
	});
});

describe("edit tools write through the journal", () => {
	it("editor create/replace/insert are journaled and their results are unchanged", async () => {
		process.env.ROGUE_FILE_JOURNAL_DIR = journalRoot;
		const editor = createEditorExecutor();
		const file = path.join(work, "code.ts");
		expect(
			await editor({ path: file, new_text: "a\nb\n" }, work, ctx),
		).toBe(`File created successfully at: ${file}`);
		const edited = await editor(
			{ path: file, old_text: "b", new_text: "B" },
			work,
			ctx,
		);
		expect(edited.startsWith(`Edited ${file}`)).toBe(true);
		await editor({ path: file, new_text: "z", insert_line: 1 }, work, ctx);
		const changes = await new FileChangeJournal(journalRoot).list(SESSION);
		expect(changes.map((c) => c.op)).toEqual(["create", "modify", "modify"]);
		expect(changes.every((c) => c.status === "applied")).toBe(true);
		const undo = await new FileChangeJournal(journalRoot).revertAll(SESSION);
		expect(undo.result).toBe("done");
		expect(await exists(file)).toBe(false);
	});

	it("editor without a session id still writes atomically and journals nothing", async () => {
		process.env.ROGUE_FILE_JOURNAL_DIR = journalRoot;
		const editor = createEditorExecutor();
		const file = path.join(work, "x.txt");
		await editor({ path: file, new_text: "hi" }, work, {
			agentId: "a",
			iteration: 1,
		});
		expect(await read(file)).toBe("hi");
		expect(await nodeFs.readdir(journalRoot)).toEqual([]);
	});

	it("apply_patch add/update/delete/move are journaled; a move is two linked entries", async () => {
		process.env.ROGUE_FILE_JOURNAL_DIR = journalRoot;
		await nodeFs.writeFile(path.join(work, "keep.txt"), "one\ntwo\n");
		await nodeFs.writeFile(path.join(work, "gone.txt"), "bye\n");
		await nodeFs.writeFile(path.join(work, "old.txt"), "moving\n");
		const patch = [
			"*** Begin Patch",
			"*** Add File: added.txt",
			"+fresh",
			"*** Update File: keep.txt",
			"@@",
			" one",
			"-two",
			"+TWO",
			"*** Delete File: gone.txt",
			"*** Update File: old.txt",
			"*** Move to: moved.txt",
			"@@",
			"-moving",
			"+moved",
			"*** End Patch",
		].join("\n");
		await createApplyPatchExecutor()({ input: patch }, work, ctx);
		const j = new FileChangeJournal(journalRoot);
		const changes = await j.list(SESSION);
		expect(changes).toHaveLength(5);
		const moveEntries = changes.filter((c) => c.groupId);
		expect(moveEntries).toHaveLength(2);
		expect(moveEntries[0]?.groupId).toBe(moveEntries[1]?.groupId);
		expect((await j.revertAll(SESSION)).result).toBe("done");
		expect(await read(path.join(work, "keep.txt"))).toBe("one\ntwo\n");
		expect(await read(path.join(work, "gone.txt"))).toBe("bye\n");
		expect(await read(path.join(work, "old.txt"))).toBe("moving\n");
		expect(await exists(path.join(work, "added.txt"))).toBe(false);
		expect(await exists(path.join(work, "moved.txt"))).toBe(false);
	});
});

describe("Windows path case", () => {
	it("treats drive-letter and folder case as the same file on win32 only", () => {
		expect(filePathKey("C:\\Proj\\A.ts", "win32")).toBe(
			filePathKey("c:\\proj\\a.ts", "win32"),
		);
		expect(filePathKey("/p/A.ts", "linux")).not.toBe(
			filePathKey("/p/a.ts", "linux"),
		);
	});

	it.skipIf(process.platform !== "win32")(
		"orders and undoes edits to one file made through differently-cased paths",
		async () => {
			const file = path.join(work, "a.txt");
			const upper = file.replace(/^[a-z]:/, (d) => d.toUpperCase());
			const lower = file.replace(/^[A-Z]:/, (d) => d.toLowerCase());
			await nodeFs.writeFile(file, "v0");
			await write(upper, "v1");
			await write(lower, "v2");
			const [older, newer] = await journal.inspect(SESSION);
			expect(older?.laterChangeId).toBe(newer?.id);
			// Disk holds v2: neither of the older change's versions.
			expect(older?.diskState).toBe("modified");
			expect((await journal.revert(SESSION, older?.id ?? "")).result).toBe(
				"blocked",
			);
			const all = await journal.revertAll(SESSION);
			expect(all).toMatchObject({ result: "done", conflicts: [] });
			expect(await read(file)).toBe("v0");
		},
	);
});

describe("journal location", () => {
	it("is off unless the host pins the data dir", () => {
		expect(resolveFileJournalRoot({})).toBeUndefined();
		expect(
			resolveFileJournalRoot({ CLINE_DIR: "C:\\x", ROGUE_FILE_JOURNAL: "0" }),
		).toBeUndefined();
		expect(resolveFileJournalRoot({ ROGUE_FILE_JOURNAL_DIR: "D:\\j" })).toBe(
			"D:\\j",
		);
	});

	it("maps unsafe session ids to a hashed key", () => {
		expect(sessionJournalKey("abc_1.2")).toBe("abc_1.2");
		expect(sessionJournalKey("../evil")).toMatch(/^h-[a-f0-9]{32}$/);
	});
});
