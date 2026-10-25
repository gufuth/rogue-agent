/**
 * Atomic file writes (Rogue Agent recovery).
 *
 * The bytes go to a temporary file in the same directory, are flushed to disk,
 * and only then renamed over the target. A crash at any point leaves either the
 * old file or the new file, never a half-written one. The worst leftover is an
 * orphan temp file named `.<name>.rogue-tmp-*`, which never replaces anything.
 *
 * Windows: rename over an existing file can fail with EPERM/EBUSY/EACCES while
 * an editor, indexer or antivirus holds a handle, so the rename is retried a
 * few times with a short backoff before giving up. The temp file is always
 * removed on failure.
 */
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import * as path from "node:path";

/** The slice of `fs/promises` the writer uses; injectable for crash tests. */
export interface AtomicWriteFs {
	open: typeof nodeFs.open;
	rename: typeof nodeFs.rename;
	unlink: typeof nodeFs.unlink;
	lstat: typeof nodeFs.lstat;
	stat: typeof nodeFs.stat;
	realpath: typeof nodeFs.realpath;
	chmod: typeof nodeFs.chmod;
	mkdir: typeof nodeFs.mkdir;
}

export interface AtomicWriteOptions {
	encoding?: BufferEncoding;
	/** Create missing parent directories. @default false */
	mkdirp?: boolean;
	/** Rename retries for transient Windows sharing errors. @default 8 */
	renameRetries?: number;
	fs?: AtomicWriteFs;
}

const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
export const ATOMIC_TEMP_MARKER = ".rogue-tmp-";

function errorCode(error: unknown): string | undefined {
	return error && typeof error === "object" && "code" in error
		? String((error as { code?: unknown }).code)
		: undefined;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Follow a symlink so the link itself survives and its target gets the
 * content, which is what a plain `writeFile` would have done.
 */
async function resolveWriteTarget(
	fs: AtomicWriteFs,
	target: string,
): Promise<string> {
	try {
		const info = await fs.lstat(target);
		if (info.isSymbolicLink()) {
			return await fs.realpath(target);
		}
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw error;
	}
	return target;
}

export async function atomicWriteFile(
	target: string,
	data: string | Uint8Array,
	options: AtomicWriteOptions = {},
): Promise<void> {
	const fs = options.fs ?? nodeFs;
	const encoding = options.encoding ?? "utf-8";
	const retries = options.renameRetries ?? 8;
	const bytes =
		typeof data === "string" ? Buffer.from(data, encoding) : Buffer.from(data);
	const finalPath = await resolveWriteTarget(fs, target);
	const dir = path.dirname(finalPath);
	if (options.mkdirp) {
		await fs.mkdir(dir, { recursive: true });
	}
	let existingMode: number | undefined;
	try {
		existingMode = (await fs.stat(finalPath)).mode;
	} catch {
		existingMode = undefined;
	}
	const tempPath = path.join(
		dir,
		`.${path.basename(finalPath)}${ATOMIC_TEMP_MARKER}${process.pid}-${randomBytes(4).toString("hex")}`,
	);
	let tempCreated = false;
	try {
		const handle = await fs.open(tempPath, "wx");
		tempCreated = true;
		try {
			await handle.writeFile(bytes);
			await handle.sync();
		} finally {
			await handle.close();
		}
		if (existingMode !== undefined && process.platform !== "win32") {
			await fs.chmod(tempPath, existingMode & 0o7777).catch(() => undefined);
		}
		for (let attempt = 0; ; attempt++) {
			try {
				await fs.rename(tempPath, finalPath);
				tempCreated = false;
				break;
			} catch (error) {
				const code = errorCode(error);
				if (
					attempt >= retries ||
					!code ||
					!TRANSIENT_RENAME_CODES.has(code)
				) {
					throw error;
				}
				await sleep(15 * (attempt + 1));
			}
		}
	} finally {
		if (tempCreated) {
			await fs.unlink(tempPath).catch(() => undefined);
		}
	}
}
