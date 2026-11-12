import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
	const original = await importOriginal<typeof import("node:child_process")>();
	return { ...original, spawn: spawnMock };
});

import { createDefaultMcpServerClientFactory } from "./client";

function fakeChild() {
	const child = new EventEmitter() as EventEmitter & {
		stdin: PassThrough;
		stdout: PassThrough;
		stderr: PassThrough;
		kill: ReturnType<typeof vi.fn>;
		pid: number;
	};
	child.stdin = new PassThrough();
	child.stdout = new PassThrough();
	child.stderr = new PassThrough();
	child.pid = 4242;
	const finish = () =>
		setImmediate(() => {
			child.emit("exit", 0, null);
			child.emit("close");
		});
	child.kill = vi.fn(() => {
		finish();
		return true;
	});
	child.stdin.on("finish", finish);
	return child;
}

afterEach(() => {
	spawnMock.mockReset();
});

describe("StdioMcpClient spawn options", () => {
	it("never asks the platform to run the server through a shell", async () => {
		spawnMock.mockImplementation(() => fakeChild());
		const client = await createDefaultMcpServerClientFactory()({
			name: "spawn-options",
			transport: {
				type: "stdio",
				command: process.execPath,
				args: ["server.js", "a&b", "x|y", "^c", "100%"],
			},
			timeoutSeconds: 1,
		});

		const connecting = client.connect().catch(() => undefined);
		await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
		const [file, args, options] = spawnMock.mock.calls[0] as [
			string,
			string[],
			Record<string, unknown>,
		];
		expect(options.shell).toBeFalsy();
		// The metacharacters reach the child as plain argv entries for a real
		// executable, never inside a command line a shell could re-parse.
		expect(typeof file).toBe("string");
		expect(Array.isArray(args)).toBe(true);
		await client.disconnect().catch(() => undefined);
		await connecting;
	});
});
