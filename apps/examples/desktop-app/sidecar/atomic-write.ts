/**
 * Wave 12, item 3: write a file so a crash or a full disk can never leave it
 * half written. The new content goes to a temp file in the same folder first
 * and is moved over the real file only after the whole write succeeded. On
 * any failure the old file is untouched and the temp file is removed.
 */
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function writeFileAtomicSync(path: string, data: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
	try {
		writeFileSync(temp, data, "utf8");
		renameSync(temp, path);
	} catch (error) {
		try {
			rmSync(temp, { force: true });
		} catch {
			// Nothing more to do; the original file is still whole.
		}
		throw error;
	}
}
