// Wave 12, item 5: the licences ship inside the installer.
//
// The installer is listed with 7-Zip (it reads the NSIS payload without
// running anything). The release installer must contain the licence, the
// notice, the third-party notices, the generated dependency report and both
// font licences, and each must be a real file, not an empty one.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

export const REQUIRED_IN_INSTALLER = [
	"legal\\LICENSE.txt",
	"legal\\NOTICE.txt",
	"legal\\THIRD_PARTY_NOTICES.md",
	"legal\\DEPENDENCY_LICENSES.txt",
	"legal\\fonts\\Inter-OFL.txt",
	"legal\\fonts\\GeistMono-OFL.txt",
];

type Listed = { path: string; size: number };

export function parse7zListing(text: string): Listed[] {
	const out: Listed[] = [];
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(
			/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [.D][.R][.H][.S][.A]\s+(\d+)\s+(?:\d+\s+)?(.+)$/,
		);
		if (m) out.push({ size: Number(m[1]), path: m[2].trim() });
	}
	return out;
}

export function missingLicences(listed: Listed[]): string[] {
	const have = new Map(listed.map((f) => [f.path.toLowerCase(), f.size]));
	return REQUIRED_IN_INSTALLER.filter(
		(p) => !((have.get(p.toLowerCase()) ?? 0) > 0),
	);
}

const REPO = resolve(__dirname, "..", "..", "..", "..", "..");
const SEVEN_ZIP = "C:\\Program Files\\7-Zip\\7z.exe";

describe("wave 12, item 5: licences in the installer", () => {
	it("the check notices a missing or empty licence file", () => {
		const listing = [
			"2026-11-11 13:36:40 ....A       100260               legal\\DEPENDENCY_LICENSES.txt",
			"2026-11-07 16:33:16 ....A        11344               legal\\LICENSE.txt",
			"2026-11-07 16:33:16 ....A            0               legal\\NOTICE.txt",
			"2026-10-24 20:49:02 ....A         4477               legal\\fonts\\Inter-OFL.txt",
		].join("\n");
		expect(missingLicences(parse7zListing(listing)).sort()).toEqual(
			[
				"legal\\NOTICE.txt",
				"legal\\THIRD_PARTY_NOTICES.md",
				"legal\\fonts\\GeistMono-OFL.txt",
			].sort(),
		);
	});

	it("the source folder that the installer is built from has every licence", () => {
		const legal = join(REPO, "upstream", "apps", "examples", "desktop-app", "src-tauri", "legal");
		for (const rel of REQUIRED_IN_INSTALLER) {
			const file = join(legal, rel.replace(/^legal\\/, "").replace(/\\/g, "/"));
			expect(existsSync(file), file).toBe(true);
			expect(statSync(file).size, file).toBeGreaterThan(0);
		}
		const conf = JSON.parse(
			readFileSync(
				join(REPO, "upstream", "apps", "examples", "desktop-app", "src-tauri", "tauri.conf.json"),
				"utf8",
			),
		);
		expect(conf.bundle.resources).toContain("legal/**/*");
	});

	it("the dependency report is generated in each build, not kept from an old one", () => {
		const script = readFileSync(
			join(REPO, "frozen-build-3a4308f171", "build2.ps1"),
			"utf8",
		);
		expect(script).toContain("rogue-license-report.mjs");
	});

	it("the release installer really contains every licence file", () => {
		const { version } = JSON.parse(
			readFileSync(join(__dirname, "..", "package.json"), "utf8"),
		) as { version: string };
		const candidates = [
			join(REPO, "release", `Rogue-Agent-${version}-setup.exe`),
			join(__dirname, "..", "dist", "desktop", `Rogue Agent_${version}_x64-setup.exe`),
		];
		const installer = candidates.find((p) => existsSync(p));
		if (!installer) {
			if (process.env.ROGUE_REQUIRE_INSTALLER === "1") {
				expect(installer, `Missing built installer in ${candidates.join(" or ")}`).toBeTruthy();
			}
			return;
		}
		expect(existsSync(SEVEN_ZIP), "7-Zip is needed to list the installer").toBe(true);
		const run = spawnSync(SEVEN_ZIP, ["l", installer], { encoding: "utf8" });
		expect(run.status).toBe(0);
		const listed = parse7zListing(run.stdout);
		expect(listed.length).toBeGreaterThan(50);
		expect(missingLicences(listed)).toEqual([]);
	});
});
