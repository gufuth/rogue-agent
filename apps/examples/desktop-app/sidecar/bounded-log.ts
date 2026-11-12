/**
 * Bounded log files (wave 11, item 7).
 *
 * A log file that would pass its size limit is rotated first: name -> name.1,
 * name.1 -> name.2, and so on up to `keep` old files; the oldest is dropped.
 * Nothing is ever read whole just to get the end of a file.
 */
import {
	appendFileSync,
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

export type BoundedLogOptions = {
	/** Largest size a live file may reach before it is rotated. */
	maxBytes: number;
	/** How many rotated files to keep (name.1 ... name.N). */
	keep: number;
};

/** Session stream log: 10 MiB live file, 3 old files. */
export const STREAM_LOG_LIMITS: BoundedLogOptions = {
	maxBytes: 10 * 1024 * 1024,
	keep: 3,
};

/** Routing events: 2 MiB live file, 2 old files. */
export const ROUTING_LOG_LIMITS: BoundedLogOptions = {
	maxBytes: 2 * 1024 * 1024,
	keep: 2,
};

function rotatedName(file: string, n: number): string {
	return `${file}.${n}`;
}

/**
 * One record may never be larger than the whole cap (wave 13). A record that
 * is too big is replaced by a short note that says how many bytes were left out.
 */
export function boundRecord(line: string, maxBytes: number): string {
	const size = Buffer.byteLength(line);
	if (size <= maxBytes) return line;
	return `${JSON.stringify({ truncated: true, omittedBytes: size })}
`;
}

function needsRotation(size: number, incoming: number, max: number): boolean {
	return size > 0 && size + incoming > max;
}

export function rotateSync(file: string, keep: number): void {
	if (keep < 1) {
		rmSync(file, { force: true });
		return;
	}
	rmSync(rotatedName(file, keep), { force: true });
	for (let n = keep - 1; n >= 1; n--) {
		if (existsSync(rotatedName(file, n))) {
			renameSync(rotatedName(file, n), rotatedName(file, n + 1));
		}
	}
	renameSync(file, rotatedName(file, 1));
}

export function appendBoundedLineSync(
	file: string,
	line: string,
	options: BoundedLogOptions,
): void {
	mkdirSync(dirname(file), { recursive: true });
	line = boundRecord(line, options.maxBytes);
	const incoming = Buffer.byteLength(line);
	const size = existsSync(file) ? statSync(file).size : 0;
	if (needsRotation(size, incoming, options.maxBytes)) {
		rotateSync(file, options.keep);
	}
	appendFileSync(file, line, "utf8");
}

export async function appendBoundedLine(
	file: string,
	line: string,
	options: BoundedLogOptions,
): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	line = boundRecord(line, options.maxBytes);
	const incoming = Buffer.byteLength(line);
	let size = 0;
	try {
		size = (await stat(file)).size;
	} catch {
		size = 0;
	}
	if (needsRotation(size, incoming, options.maxBytes)) {
		if (options.keep < 1) {
			await rm(file, { force: true });
		} else {
			await rm(rotatedName(file, options.keep), { force: true });
			for (let n = options.keep - 1; n >= 1; n--) {
				try {
					await rename(rotatedName(file, n), rotatedName(file, n + 1));
				} catch {
					// Missing older file: nothing to shift.
				}
			}
			await rename(file, rotatedName(file, 1));
		}
	}
	await appendFile(file, line, "utf8");
}

/**
 * The last `maxBytes` of a text file, cut at a line start so every returned
 * line is whole. Reads only that window, however large the file is.
 */
export function readTailText(file: string, maxBytes: number): string {
	if (!existsSync(file)) return "";
	const fd = openSync(file, "r");
	try {
		const size = fstatSync(fd).size;
		const start = Math.max(0, size - maxBytes);
		const length = size - start;
		const buffer = Buffer.alloc(length);
		let read = 0;
		while (read < length) {
			const n = readSync(fd, buffer, read, length - read, start + read);
			if (n <= 0) break;
			read += n;
		}
		let text = buffer.subarray(0, read).toString("utf8");
		if (start > 0) {
			// The window began mid-line: drop that partial first line.
			const firstBreak = text.indexOf("\n");
			text = firstBreak === -1 ? "" : text.slice(firstBreak + 1);
		}
		return text;
	} finally {
		closeSync(fd);
	}
}
