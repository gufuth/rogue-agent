import { describe, expect, it } from "vitest";
import { pickListeningServers, type ProcessRow } from "./listening-servers";

const row = (pid: number, ppid: number, name: string, commandLine = ""): ProcessRow => ({
	pid,
	ppid,
	name,
	commandLine,
	created: String(pid * 1000),
});

describe("pickListeningServers", () => {
	const table = [
		row(1, 0, "explorer.exe"),
		row(10, 1, "app.exe"),
		row(20, 10, "sidecar.exe"),
		row(30, 20, "hub.exe"),
		row(40, 30, "dc-mcp.exe"), // MCP tool process
		row(50, 40, "node.exe", "node server.js"), // server started through the MCP tool
		row(60, 1, "chrome.exe"),
		row(70, 50, "node.exe", "node worker.js"),
	];

	it("finds a server started through any tool below the app", () => {
		const out = pickListeningServers(table, [{ pid: 50, port: 8000 }], [20, 30]);
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ pid: 50, ports: [8000], id: "listen-50-50000" });
		expect(out[0].ancestors).toEqual([50, 40]);
	});

	it("ignores listeners outside the app and the roots themselves", () => {
		const out = pickListeningServers(
			table,
			[
				{ pid: 60, port: 9222 },
				{ pid: 30, port: 5000 },
			],
			[20, 30],
		);
		expect(out).toEqual([]);
	});

	it("merges several ports of one server and sorts them", () => {
		const out = pickListeningServers(
			table,
			[
				{ pid: 50, port: 8001 },
				{ pid: 50, port: 8000 },
			],
			[30],
		);
		expect(out[0].ports).toEqual([8000, 8001]);
	});

	it("survives a parent loop", () => {
		const loop = [row(5, 6, "a.exe"), row(6, 5, "b.exe")];
		expect(pickListeningServers(loop, [{ pid: 5, port: 1 }], [99])).toEqual([]);
	});
});
