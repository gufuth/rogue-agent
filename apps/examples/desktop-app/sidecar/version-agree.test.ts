import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("one product version everywhere", () => {
	it("package.json, tauri.conf.json, Cargo.toml and Cargo.lock all say 1.2.0", () => {
		const pkg = JSON.parse(read("package.json")).version;
		const tauri = JSON.parse(read("src-tauri/tauri.conf.json")).version;
		const cargo = /^version\s*=\s*"([^"]+)"/m.exec(read("src-tauri/Cargo.toml"))?.[1];
		const lock = /name = "cline-app"\r?\nversion = "([^"]+)"/.exec(
			read("src-tauri/Cargo.lock"),
		)?.[1];
		expect([pkg, tauri, cargo, lock]).toEqual(["1.2.0", "1.2.0", "1.2.0", "1.2.0"]);
	});
});
