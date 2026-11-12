// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
	chooseVariant,
	leastUsedIndex,
	type MatrixSlot,
	resetCopyMatrixForTests,
	variantPair,
	variantsOf,
} from "./copy-matrix";
import { MATRIX_LINES } from "./copy-matrix-lines";
import {
	classifyFlavorCommand,
	earnedLineForToolCall,
	FLAVOR_MAX_CHARS,
	FLAVOR_VARIANTS,
	FLAVORS,
	pickFlavorVariant,
} from "./status-flavor";

const ok = [{ success: true, result: "" }];
const okWith = (result: string) => [{ success: true, result }];
const bad = [{ success: false, error: "exit 1" }];
const run = (command: string, result: unknown = ok) =>
	earnedLineForToolCall({
		toolName: "run_commands",
		input: { commands: [command] },
		result,
	});

describe("comment lines v2: classification", () => {
	it.each([
		["npm run lint", "lint"],
		["bun run lint", "lint"],
		["eslint src", "lint"],
		["biome check .", "lint"],
		["ruff check .", "lint"],
		["npx prettier --check .", "lint"],
		["tsc --noEmit", "typecheck"],
		["npx tsc -p tsconfig.json --noEmit", "typecheck"],
		["bun run typecheck", "typecheck"],
		["mypy src", "typecheck"],
		["cargo check", "typecheck"],
		["npm run build", "build"],
		["bun run build:sdk", "build"],
		["vite build", "build"],
		["cargo build", "build"],
		["npm install", "install"],
		["npm ci", "install"],
		["bun install --frozen-lockfile", "install"],
		["pip install -r requirements.txt", "install"],
	])("%s earns %s", (command, key) => {
		expect(classifyFlavorCommand(command)).toBe(key);
	});

	it.each([
		"npm install left-pad",
		"bun add zod",
		"pip install requests",
		"eslint --fix src",
		"biome check --write .",
		"npx prettier --write .",
		"npm run build -- --watch",
		"tsc",
		"npm run lint && npm test",
		"npm run lint | tee out.txt",
	])("%s earns nothing", (command) => {
		expect(classifyFlavorCommand(command)).toBeNull();
	});
});

describe("comment lines v2: result lines", () => {
	it("earns a result line only when the command exited 0", () => {
		expect(run("npm run build")?.factual).toBe("Built the app successfully.");
		expect(run("npm run build")?.phase).toBe("result");
		expect(run("npm run build", bad)).toBeNull();
		expect(run("npm run build", null)).toBeNull();
	});
	it("earns nothing for a build that printed warnings (S38 stays cut)", () => {
		expect(run("npm run build", okWith("2 warnings"))).toBeNull();
	});
	it("keeps the plain fact only when a lint pass printed warnings", () => {
		const line = run("npm run lint", okWith("1 warning found"));
		expect(line?.factual).toBe("Tidiness check passed.");
		expect(line?.quip).toBeNull();
		expect(run("npm run lint")?.quip).not.toBeNull();
	});
});

describe("comment lines v2: tool lines", () => {
	const call = (toolName: string, input: unknown, result: unknown = null) =>
		earnedLineForToolCall({ toolName, input, result });
	it("earns a search line only while a search runs", () => {
		expect(call("search_codebase", { queries: ["x"] })?.key).toBe("search");
		expect(call("search_codebase", { queries: ["x"] }, ok)).toBeNull();
		expect(call("search_web", { queries: ["x"] })?.key).toBe("web");
		expect(call("search_web", { queries: ["x"] }, ok)).toBeNull();
	});
	it("earns a docs line for a README or docs file while it is read", () => {
		for (const path of ["README.md", "docs/setup.md", "pkg/README.rst"]) {
			expect(call("read_files", { files: [{ path }] })?.key).toBe("docs");
		}
		expect(call("read_files", { files: [{ path: "README.md" }] }, ok)).toBeNull();
	});
	it("does not treat code, logs, changelogs or secrets as docs", () => {
		for (const path of [
			"src/index.ts",
			"CHANGELOG.md",
			"docs/.env",
			".npmrc",
		]) {
			expect(call("read_files", { files: [{ path }] })?.key).not.toBe("docs");
		}
		expect(call("read_files", { files: [{ path: "logs/app.log" }] })?.key).toBe(
			"logs",
		);
	});
});

describe("comment lines v2: every wording is used", () => {
	it("gives each new line three wordings with unique ids that fit", () => {
		const keys = ["lint", "typecheck", "build", "install", "search", "docs", "web"] as const;
		const ids = new Set<string>();
		for (const key of keys) {
			const variants = FLAVOR_VARIANTS[key];
			expect(variants).toHaveLength(3);
			expect(variants?.[0].id).toBe(FLAVORS[key].id);
			expect(variants?.[0].quip).toBe(FLAVORS[key].quip);
			for (const variant of variants ?? []) {
				expect(ids.has(variant.id)).toBe(false);
				ids.add(variant.id);
				expect(variant.quip.length).toBeLessThanOrEqual(60);
				expect(variant.quip.length).toBeLessThanOrEqual(FLAVOR_MAX_CHARS);
				expect(variant.quip).not.toMatch(/[!?]|\byou\b/i);
			}
		}
	});
	it("takes the least-seen wording, earliest first, so all three get used", () => {
		const views: Record<string, number> = {};
		const seen: string[] = [];
		for (let turn = 0; turn < 6; turn++) {
			const picked = pickFlavorVariant("build", views);
			seen.push(picked.id);
			views[picked.id] = (views[picked.id] ?? 0) + 1;
		}
		expect(seen).toEqual([
			"BUILD-PASS-01",
			"BUILD-PASS-02",
			"BUILD-PASS-03",
			"BUILD-PASS-01",
			"BUILD-PASS-02",
			"BUILD-PASS-03",
		]);
	});
	it("returns the only wording of a line that has one", () => {
		expect(pickFlavorVariant("history", {}).id).toBe("S25-01");
	});
});

describe("the copy matrix", () => {
	const slots = Object.keys(MATRIX_LINES) as MatrixSlot[];
	it("keeps the app's own wording first in the state slots", () => {
		expect(variantPair("listening", 0)).toMatchObject({
			title: "Request received",
			detail: "Taking it in.",
		});
		expect(variantPair("working", 0)).toMatchObject({
			title: "Working",
			detail: "Thinking",
		});
		expect(variantPair("approval", 0).detail).toBe(
			"Review the pending tool call below.",
		);
		expect(variantPair("done", 0)).toMatchObject({
			title: "Run finished",
			detail: "The result is above.",
		});
	});
	it("breaks ties toward the lowest index", () => {
		expect(leastUsedIndex([0, 0, 0])).toBe(0);
		expect(leastUsedIndex([2, 1, 1])).toBe(1);
		expect(leastUsedIndex([1, 1, 0])).toBe(2);
	});
	it.each(slots)("%s uses every wording before repeating any", (slot) => {
		resetCopyMatrixForTests();
		const size = variantsOf(slot).length;
		const first = Array.from({ length: size }, () => chooseVariant(slot));
		expect([...first].sort((a, b) => a - b)).toEqual([...Array(size).keys()]);
		expect(chooseVariant(slot)).toBe(0);
	});
	it("never says an approval pauses everything", () => {
		for (const pair of variantsOf("approval")) {
			expect(`${pair.title} ${pair.detail}`).not.toMatch(
				/nothing runs|everything|all work/i,
			);
		}
	});
	it("never claims more than a normal finish in the done wordings", () => {
		for (const pair of variantsOf("done")) {
			expect(`${pair.title} ${pair.detail}`).not.toMatch(
				/success|complete|solved|fixed/i,
			);
		}
	});
	it("shows the About support line without naming one provider", () => {
		for (const pair of variantsOf("aboutSupport")) {
			expect(`${pair.title} ${pair.detail}`).not.toMatch(/openrouter/i);
		}
	});
	it("wraps an out-of-range index", () => {
		expect(variantPair("done", variantsOf("done").length)).toEqual(
			variantPair("done", 0),
		);
	});
});
