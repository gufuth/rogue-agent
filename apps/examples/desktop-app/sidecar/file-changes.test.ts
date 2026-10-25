import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// The app's vitest resolves @cline/core to its built dist; import the source
// directly so these tests exercise the current journal code.
import {
	FileChangeJournal,
	writeFileRecorded,
} from "../../../../sdk/packages/core/src/services/file-journal";
import { handleFileChangeCommand, MAX_DIFF_TEXT_BYTES } from "./file-changes";

let work: string;
let root: string;
let journal: FileChangeJournal;
const sessionId = "sess_abc";

beforeEach(async () => {
	work = await fs.mkdtemp(path.join(os.tmpdir(), "rogue-changes-work-"));
	root = await fs.mkdtemp(path.join(os.tmpdir(), "rogue-changes-data-"));
	journal = new FileChangeJournal(root);
});

afterEach(async () => {
	await fs.rm(work, { recursive: true, force: true, maxRetries: 5 });
	await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const agentWrite = (p: string, content: string | null) =>
	writeFileRecorded({
		path: p,
		content,
		context: { sessionId },
		tool: "editor",
		journal,
	});
const call = (command: string, args: Record<string, unknown> = {}) =>
	handleFileChangeCommand(command, { sessionId, ...args }, { journal });

describe("file change sidecar commands", () => {
	it("ignores commands that are not its own", async () => {
		expect(
			await handleFileChangeCommand("routing_events_read", { sessionId }),
		).toBeUndefined();
	});

	it("rejects unsafe session ids and change ids", async () => {
		await expect(
			handleFileChangeCommand("file_changes_list", { sessionId: "../x" }, { journal }),
		).rejects.toThrow("invalid session id");
		await expect(
			call("file_change_revert", { changeId: "../../etc" }),
		).rejects.toThrow("invalid change id");
	});

	it("reports the journal as unavailable instead of an empty success", async () => {
		expect(
			await handleFileChangeCommand(
				"file_changes_list",
				{ sessionId },
				{ journal: null },
			),
		).toEqual({ enabled: false, changes: [] });
	});

	it("lists, shows content, warns on conflict and undoes", async () => {
		const file = path.join(work, "a.txt");
		await fs.writeFile(file, "before\n");
		await agentWrite(file, "after\n");

		const listed = (await call("file_changes_list")) as {
			enabled: boolean;
			changes: Array<{ id: string; diskState: string; status: string }>;
		};
		expect(listed.enabled).toBe(true);
		expect(listed.changes).toHaveLength(1);
		const id = listed.changes[0]?.id ?? "";
		expect(listed.changes[0]).toMatchObject({
			status: "applied",
			diskState: "matches_after",
		});

		expect(await call("file_change_content", { changeId: id })).toMatchObject({
			result: "ok",
			before: "before\n",
			after: "after\n",
			binary: false,
		});

		await fs.writeFile(file, "user edit\n");
		const relisted = (await call("file_changes_list")) as {
			changes: Array<{ diskState: string }>;
		};
		expect(relisted.changes[0]?.diskState).toBe("modified");
		expect(await call("file_change_revert", { changeId: id })).toMatchObject({
			result: "conflict",
		});
		expect(await fs.readFile(file, "utf8")).toBe("user edit\n");
		expect(
			await call("file_change_revert", { changeId: id, force: true }),
		).toMatchObject({ result: "reverted", forced: true });
		expect(await fs.readFile(file, "utf8")).toBe("before\n");
	});

	it("undo all restores every file of the task", async () => {
		const a = path.join(work, "a.txt");
		const b = path.join(work, "b.txt");
		await fs.writeFile(a, "A");
		await agentWrite(a, "A2");
		await agentWrite(b, "B");
		expect(await call("file_changes_revert_all")).toMatchObject({
			result: "done",
		});
		expect(await fs.readFile(a, "utf8")).toBe("A");
		await expect(fs.access(b)).rejects.toThrow();
	});

	it("marks binary content and caps very large text for display", async () => {
		const bin = path.join(work, "x.bin");
		await fs.writeFile(bin, Buffer.from([1, 0, 2]));
		await agentWrite(bin, "text now");
		const big = path.join(work, "big.txt");
		await agentWrite(big, "y".repeat(MAX_DIFF_TEXT_BYTES + 10));
		const { changes } = (await call("file_changes_list")) as {
			changes: Array<{ id: string }>;
		};
		expect(
			await call("file_change_content", { changeId: changes[0]?.id }),
		).toMatchObject({ binary: true, before: null });
		const bigContent = (await call("file_change_content", {
			changeId: changes[1]?.id,
		})) as { truncated: boolean; after: string };
		expect(bigContent.truncated).toBe(true);
		expect(bigContent.after.length).toBe(MAX_DIFF_TEXT_BYTES);
	});
});
