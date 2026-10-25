/**
 * The one write path for the agent's file tools: journal first, then an
 * atomic write, then the completion record. When no journal is configured (or
 * the tool call carries no session id) the write is still atomic.
 */
import * as nodeFs from "node:fs/promises";
import type { AgentToolContext } from "@cline/shared";
import { type AtomicWriteFs, atomicWriteFile } from "./atomic-write";
import {
	type FileChangeJournal,
	getDefaultFileJournal,
	readBytesOrNull,
} from "./journal";

export interface RecordedWriteParams {
	path: string;
	/** New content, or null to delete the file. */
	content: string | null;
	encoding?: BufferEncoding;
	context?: Pick<AgentToolContext, "sessionId" | "conversationId" | "toolCallId">;
	tool: string;
	/** Links the entries of one multi-file operation (e.g. a patch move). */
	groupId?: string;
	mkdirp?: boolean;
	/** `undefined` = the default journal; `null` = never journal. */
	journal?: FileChangeJournal | null;
	fs?: AtomicWriteFs;
}

function sessionKeyFor(
	context: RecordedWriteParams["context"],
): string | undefined {
	return context?.sessionId?.trim() || context?.conversationId?.trim() || undefined;
}

async function applyWrite(params: RecordedWriteParams): Promise<void> {
	if (params.content === null) {
		await (params.fs ?? nodeFs).unlink(params.path).catch((error) => {
			if ((error as { code?: string })?.code !== "ENOENT") throw error;
		});
		return;
	}
	await atomicWriteFile(params.path, params.content, {
		encoding: params.encoding ?? "utf-8",
		mkdirp: params.mkdirp === true,
		...(params.fs ? { fs: params.fs } : {}),
	});
}

export async function writeFileRecorded(
	params: RecordedWriteParams,
): Promise<void> {
	const journal =
		params.journal === undefined ? getDefaultFileJournal() : params.journal;
	const sessionId = sessionKeyFor(params.context);
	if (!journal || !sessionId) {
		await applyWrite(params);
		return;
	}
	const before = await readBytesOrNull(params.path);
	const after =
		params.content === null
			? null
			: Buffer.from(params.content, params.encoding ?? "utf-8");
	let id: string;
	try {
		id = await journal.begin({
			sessionId,
			...(params.context?.toolCallId
				? { toolCallId: params.context.toolCallId }
				: {}),
			tool: params.tool,
			...(params.groupId ? { groupId: params.groupId } : {}),
			path: params.path,
			before,
			after,
		});
	} catch (error) {
		throw new Error(
			`Could not record undo information for ${params.path}, so the file was not changed: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	}
	try {
		await applyWrite(params);
	} catch (error) {
		await journal.fail(sessionId, id, error).catch(() => undefined);
		throw error;
	}
	// If this record cannot be written the change stays "uncertain", which is
	// the honest status: the write happened but was not confirmed.
	await journal.complete(sessionId, id).catch(() => undefined);
}
