import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolContext } from "@cline/shared";
import { afterEach, describe, expect, it } from "vitest";
import { probeProcessStartTokenAsync } from "../../../runtime/process-start-token";
import {
	DETACHED_LOG_ACTIVE_COMMAND_FILENAME,
	DETACHED_LOG_DIRECTORY_PREFIX,
	listBackgroundCommands,
	looksLikeBackgroundLaunch,
	stopBackgroundCommand,
} from "./background-commands";
import { createShellExecutor } from "./bash";

const cleanups: Array<() => void> = [];
afterEach(() => {
	while (cleanups.length) cleanups.pop()?.();
});

function sleeper() {
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		stdio: "ignore",
		windowsHide: true,
	});
	cleanups.push(() => {
		try {
			child.kill();
		} catch {}
	});
	return child;
}

async function writeMarker(root: string, pid: number, token: string, label: string) {
	const dir = join(root, `${DETACHED_LOG_DIRECTORY_PREFIX}test${pid}`);
	await mkdir(dir, { recursive: true });
	writeFileSync(
		join(dir, DETACHED_LOG_ACTIVE_COMMAND_FILENAME),
		JSON.stringify({
			version: 1,
			executionId: "x",
			pid,
			processStartToken: token,
			detachedAtMs: Date.now(),
			kind: "detached",
			label,
		}),
	);
	return dir;
}

const waitFor = async (check: () => Promise<boolean>, ms = 15_000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return true;
		await new Promise((r) => setTimeout(r, 250));
	}
	return false;
};

describe("background commands", () => {
	it("lists a live process, stops it, and then no longer lists it", async () => {
		const root = mkdtempSync(join(tmpdir(), "bg-list-"));
		cleanups.push(() => rmSync(root, { recursive: true, force: true }));
		const child = sleeper();
		const pid = child.pid!;
		const probe = await probeProcessStartTokenAsync(pid);
		expect(probe.status).toBe("found");
		await writeMarker(root, pid, (probe as { token: string }).token, "npm run dev");

		const listed = await listBackgroundCommands({ tempDirectory: root });
		expect(listed.map((item) => [item.pid, item.label])).toEqual([[pid, "npm run dev"]]);

		const result = await stopBackgroundCommand(listed[0].id, { tempDirectory: root });
		expect(result).toEqual({ stopped: true });
		expect(await listBackgroundCommands({ tempDirectory: root })).toEqual([]);
	}, 30_000);

	it("never lists or stops a reused pid (start token does not match)", async () => {
		const root = mkdtempSync(join(tmpdir(), "bg-reuse-"));
		cleanups.push(() => rmSync(root, { recursive: true, force: true }));
		const child = sleeper();
		const dir = await writeMarker(root, child.pid!, "win32:0", "old server");
		expect(await listBackgroundCommands({ tempDirectory: root })).toEqual([]);
		const result = await stopBackgroundCommand(dir.split(/[\\/]/).pop()!, {
			tempDirectory: root,
		});
		expect(result.stopped).toBe(false);
		expect((await probeProcessStartTokenAsync(child.pid!)).status).toBe("found");
	}, 30_000);

	it("rejects ids that are not marker folders", async () => {
		expect((await stopBackgroundCommand("..\\x")).stopped).toBe(false);
		expect((await stopBackgroundCommand("other-folder")).stopped).toBe(false);
	});

	it("spots commands that launch something in the background", () => {
		for (const yes of [
			"Start-Process npm -ArgumentList 'run','dev'",
			"start /b node server.js",
			"nohup python -m http.server &",
			"npm run dev &",
		]) {
			expect(looksLikeBackgroundLaunch(yes), yes).toBe(true);
		}
		for (const no of ["npm test", "git status", "echo a && echo b", "npm start"]) {
			expect(looksLikeBackgroundLaunch(no), no).toBe(false);
		}
	});

	it.skipIf(process.platform !== "win32")(
		"a Start-Process server the agent launched is recorded and can be stopped",
		async () => {
			const marker = `bgtest${Date.now()}`;
			const shell = createShellExecutor({ timeoutMs: 30_000 });
			const ctx: AgentToolContext = {
				agentId: "bg-test",
				conversationId: "bg-test",
				iteration: 1,
				sessionId: "bg-session",
			};
			const node = process.execPath.replaceAll("'", "''");
			await shell(
				`Start-Process -WindowStyle Hidden -FilePath '${node}' -ArgumentList '-e','setInterval(()=>{},1000) // ${marker}'`,
				process.cwd(),
				ctx,
			);
			let found: Awaited<ReturnType<typeof listBackgroundCommands>>[number] | undefined;
			const seen = await waitFor(async () => {
				found = (await listBackgroundCommands()).find((item) =>
					item.label.includes(marker),
				);
				return Boolean(found);
			});
			expect(seen).toBe(true);
			expect(found?.kind).toBe("left-running");
			expect(found?.sessionId).toBe("bg-session");
			cleanups.push(() => {
				try {
					process.kill(found!.pid);
				} catch {}
			});
			expect(await stopBackgroundCommand(found!.id)).toEqual({ stopped: true });
		},
		60_000,
	);
});
