#!/usr/bin/env node
// Rogue Agent build 24: gathers the legal files that ship inside the installer
// into src-tauri/legal/, and writes a dependency licence report from what is
// actually on disk (bun's package store and `cargo metadata`).
//
//   node scripts/rogue-license-report.mjs            write src-tauri/legal/
//   node scripts/rogue-license-report.mjs --selftest check the summariser
//
// Honest limits, printed into the report too: the JS list is every package in
// the build tree's package store (dev tools included, so it over-counts what
// ships), and the Rust list is every crate cargo resolves for any platform.

import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "..");
const upstream = resolve(appDir, "..", "..", "..");
const outerRoot = resolve(upstream, "..");
const legalDir = join(appDir, "src-tauri", "legal");

const COPYLEFT = /\b(A?GPL|LGPL|MPL|EPL|CDDL|EUPL|OSL|SSPL|CC-BY-SA)\b/i;

export function licenseOf(pkg) {
	if (typeof pkg.license === "string") return pkg.license.trim();
	if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
	if (Array.isArray(pkg.licenses))
		return pkg.licenses
			.map((entry) => (typeof entry === "string" ? entry : entry?.type))
			.filter(Boolean)
			.join(" OR ");
	return "";
}

export function summarise(rows) {
	const byLicense = new Map();
	for (const row of rows) {
		const key = row.license || "(none declared)";
		byLicense.set(key, (byLicense.get(key) ?? 0) + 1);
	}
	const counts = [...byLicense.entries()].sort((a, b) => b[1] - a[1]);
	const review = rows.filter((row) => !row.license || COPYLEFT.test(row.license));
	return { counts, review };
}

function jsPackages() {
	const store = join(upstream, "node_modules", ".bun");
	const rows = [];
	const seen = new Set();
	for (const entry of readdirSync(store)) {
		const modules = join(store, entry, "node_modules");
		if (!existsSync(modules)) continue;
		for (const name of readdirSync(modules)) {
			const dirs = name.startsWith("@")
				? readdirSync(join(modules, name)).map((sub) => `${name}/${sub}`)
				: [name];
			for (const pkgName of dirs) {
				const file = join(modules, pkgName, "package.json");
				if (!existsSync(file)) continue;
				let pkg;
				try {
					pkg = JSON.parse(readFileSync(file, "utf8"));
				} catch {
					continue;
				}
				if (!pkg.name || !pkg.version) continue;
				const key = `${pkg.name}@${pkg.version}`;
				if (seen.has(key)) continue;
				seen.add(key);
				rows.push({ name: pkg.name, version: pkg.version, license: licenseOf(pkg) });
			}
		}
	}
	return rows.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

// Reads Cargo.lock and looks each crate up in the local cargo registry cache,
// so the report never needs the network. Crates missing from the cache are
// listed with "(not in local cache)" rather than guessed.
export function parseCargoLock(text) {
	const rows = [];
	for (const block of text.split(/\n\[\[package\]\]\n/).slice(1)) {
		const name = /^name = "([^"]+)"/m.exec(block)?.[1];
		const version = /^version = "([^"]+)"/m.exec(block)?.[1];
		const source = /^source = "([^"]+)"/m.exec(block)?.[1] ?? "";
		if (name && version) rows.push({ name, version, source });
	}
	return rows;
}

function cargoHome() {
	if (process.env.CARGO_HOME) return process.env.CARGO_HOME;
	return join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".cargo");
}

// Preferred: the crates cargo resolves for a Windows x64 build, with the
// licence field cargo reads from each crate. Offline only; on any failure the
// caller falls back to the full lockfile list.
export function windowsCratesFromMetadata(meta) {
	const linked = new Set((meta.resolve?.nodes ?? []).map((node) => node.id));
	return meta.packages
		.filter((pkg) => linked.has(pkg.id))
		.map((pkg) => ({
			name: pkg.name,
			version: pkg.version,
			license: pkg.license ?? (pkg.license_file ? "(license file, see crate)" : ""),
		}))
		.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function rustCratesForWindows() {
	try {
		const raw = execFileSync(
			"cargo",
			[
				"metadata",
				"--format-version",
				"1",
				"--offline",
				"--filter-platform",
				"x86_64-pc-windows-msvc",
				"--manifest-path",
				join(appDir, "src-tauri", "Cargo.toml"),
			],
			{ encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
		);
		return windowsCratesFromMetadata(JSON.parse(raw));
	} catch {
		return null;
	}
}

function rustCrates() {
	const lockPath = join(appDir, "src-tauri", "Cargo.lock");
	const lockText = existsSync(lockPath)
		? readFileSync(lockPath, "utf8")
		: readFileSync(join(upstream, "Cargo.lock"), "utf8");
	const srcRoot = join(cargoHome(), "registry", "src");
	const registries = existsSync(srcRoot)
		? readdirSync(srcRoot).map((dir) => join(srcRoot, dir))
		: [];
	return parseCargoLock(lockText)
		.map(({ name, version, source }) => {
			if (!source) return { name, version, license: "(local crate, see LICENSE.txt)" };
			for (const reg of registries) {
				const toml = join(reg, `${name}-${version}`, "Cargo.toml");
				if (!existsSync(toml)) continue;
				const text = readFileSync(toml, "utf8");
				const license = /^license\s*=\s*"([^"]+)"/m.exec(text)?.[1];
				if (license) return { name, version, license };
				if (/^license-file\s*=/m.test(text)) return { name, version, license: "(license file, see crate)" };
				return { name, version, license: "" };
			}
			return { name, version, license: "(not in local cache)" };
		})
		.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function section(title, rows, note) {
	const { counts, review } = summarise(rows);
	const lines = [`## ${title}`, "", note, "", `Packages: ${rows.length}`, "", "By licence:"];
	for (const [license, count] of counts) lines.push(`  ${count.toString().padStart(5)}  ${license}`);
	lines.push("", `Needs a human look (copyleft or no licence declared): ${review.length}`);
	for (const row of review) lines.push(`  ${row.name}@${row.version}  ${row.license || "(none declared)"}`);
	lines.push("", "Full list:");
	for (const row of rows) lines.push(`  ${row.name}@${row.version}  ${row.license || "(none declared)"}`);
	lines.push("");
	return lines.join("\n");
}

function writeAtomic(path, text) {
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, text);
	renameSync(tmp, path);
}

function copyInto(source, name) {
	if (!existsSync(source)) throw new Error(`Missing legal source file: ${source}`);
	copyFileSync(source, join(legalDir, name));
}

function fontLicense(pkgDir) {
	const store = join(upstream, "node_modules", ".bun");
	const match = readdirSync(store).find((entry) => entry.startsWith(pkgDir));
	if (!match) throw new Error(`Font package not found in the store: ${pkgDir}`);
	const name = pkgDir.split("@")[1].replace("fontsource-variable+", "");
	return join(store, match, "node_modules", "@fontsource-variable", name, "LICENSE");
}

function main() {
	mkdirSync(join(legalDir, "fonts"), { recursive: true });
	copyInto(join(outerRoot, "LICENSE"), "LICENSE.txt");
	copyInto(join(outerRoot, "NOTICE"), "NOTICE.txt");
	copyInto(join(outerRoot, "THIRD_PARTY_NOTICES.md"), "THIRD_PARTY_NOTICES.md");
	copyFileSync(fontLicense("@fontsource-variable+inter@"), join(legalDir, "fonts", "Inter-OFL.txt"));
	copyFileSync(
		fontLicense("@fontsource-variable+geist-mono@"),
		join(legalDir, "fonts", "GeistMono-OFL.txt"),
	);
	const js = jsPackages();
	const windowsRust = rustCratesForWindows();
	const rust = windowsRust ?? rustCrates();
	const rustNote = windowsRust
		? "The crates cargo resolves for a Windows x64 build of the desktop shell (cargo metadata --filter-platform x86_64-pc-windows-msvc, offline), with the licence field cargo reports."
		: "cargo metadata was not available offline, so this is every crate in Cargo.lock for the desktop shell (all target platforms), which over-counts what a Windows build links. Licences are read from the local cargo registry cache. Crates marked (not in local cache) were never downloaded on the build machine, so their licence was not read here.";
	const report = [
		"# Dependency licence report",
		"",
		`Generated ${new Date().toISOString()} by scripts/rogue-license-report.mjs from files on disk.`,
		"This lists declared licence fields only. It is not legal advice and not a full bill of materials.",
		"",
		"Runtime pieces not covered by the lists below:",
		"  Bun (compiles the backend sidecar): MIT. Bun statically links JavaScriptCore/WebKit, which are LGPL-2,",
		"    and other parts under Apache-2.0, BSD and other licences; see https://github.com/oven-sh/bun/blob/main/LICENSE.md",
		"    (full text not copied here).",
		"  Microsoft WebView2 runtime: not bundled; installed by Windows or by Microsoft under its own terms.",
		"",
		section(
			"JavaScript packages",
			js,
			"Every package in the build tree's package store (upstream/node_modules/.bun). Dev and build tools are included, so this over-counts what ships.",
		),
		section("Rust crates", rust, rustNote),
	].join("\n");
	writeAtomic(join(legalDir, "DEPENDENCY_LICENSES.txt"), report);
	const jsReview = summarise(js).review.length;
	const rustReview = summarise(rust).review.length;
	console.log(
		`legal files written to ${legalDir}: ${js.length} JS packages (${jsReview} to review), ${rust.length} Rust crates (${rustReview} to review)`,
	);
}

function selftest() {
	const rows = [
		{ name: "a", version: "1", license: "MIT" },
		{ name: "b", version: "1", license: "GPL-3.0" },
		{ name: "c", version: "1", license: "" },
		{ name: "d", version: "1", license: "MIT OR Apache-2.0" },
		{ name: "e", version: "1", license: "LGPL-2.1-or-later" },
	];
	const { counts, review } = summarise(rows);
	const ok =
		counts.length === 5 &&
		review.map((row) => row.name).join(",") === "b,c,e" &&
		licenseOf({ license: { type: "BSD" } }) === "BSD" &&
		licenseOf({ licenses: [{ type: "MIT" }, "Apache-2.0"] }) === "MIT OR Apache-2.0" &&
		parseCargoLock(
			'version = 3\n\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n\n[[package]]\nname = "app"\nversion = "0.1.0"\n',
		)
			.map((row) => `${row.name}@${row.version}:${row.source ? "reg" : "local"}`)
			.join(",") === "a@1.0.0:reg,app@0.1.0:local" &&
		windowsCratesFromMetadata({
			packages: [
				{ id: "w", name: "winonly", version: "1", license: "MIT" },
				{ id: "g", name: "gtk", version: "1", license: "MIT" },
				{ id: "f", name: "filelic", version: "1", license: null, license_file: "LICENSE" },
			],
			resolve: { nodes: [{ id: "w" }, { id: "f" }] },
		})
			.map((row) => `${row.name}:${row.license}`)
			.join(",") === "filelic:(license file, see crate),winonly:MIT";
	console.log(ok ? "SELFTEST GREEN" : "SELFTEST RED");
	process.exit(ok ? 0 : 1);
}

if (process.argv.includes("--selftest")) selftest();
else main();
