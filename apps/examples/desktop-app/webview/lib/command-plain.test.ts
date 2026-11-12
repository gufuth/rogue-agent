import { describe, expect, it } from "vitest";
import {
	commandHint,
	describeCommandAsk,
	describeCommandPlain,
	describeCommandPlainRunning,
	describeCommandsPlain,
	FALLBACK_ASK,
	FALLBACK_DONE,
	FALLBACK_DOING,
} from "./command-plain";

describe("describeCommandPlain", () => {
	it.each([
		["Get-ChildItem C:\\Users\\ian\\Desktop", "Checked your Desktop folder"],
		["dir ~/Desktop", "Checked your Desktop folder"],
		["Get-ChildItem C:\\Users\\ian\\ra-test", "Looked inside ra-test"],
		["python --version; node --version", "Checked Python and Node versions"],
		["npm install left-pad", "Installed a package"],
		["python -m http.server 8000", "Started a web server"],
		["npm run dev", "Started a web server"],
		["bun run test", "Ran the tests"],
		["npm run build", "Built the project"],
		["git status", "Checked what changed"],
		["Remove-Item -Path a.txt -Force", "Deleted something"],
		["Start-Process chrome", "Opened Chrome"],
		["Start-Sleep -Seconds 90", "Waited a moment"],
		// A delete hidden behind an earlier, harmless-looking half must still show.
		["git status; Remove-Item x", "Deleted something"],
		["npm install && del old.txt", "Deleted something"],
		["powershell -Command \"rm old.txt\"", "Deleted something"],
		// A word inside a quoted file body is not a delete.
		["Set-Content index.html '<p>del</p>'", "Wrote a file"],
		["Out-File -FilePath a.txt", "Wrote a file"],
	])("%s -> %s", (command, expected) => {
		expect(describeCommandPlain(command)).toBe(expected);
	});

	it("falls back to a safe phrase for anything it does not know", () => {
		expect(describeCommandPlain("frobnicate --all")).toBe(FALLBACK_DONE);
		expect(describeCommandPlain("")).toBe(FALLBACK_DONE);
		expect(describeCommandPlainRunning("frobnicate")).toBe(FALLBACK_DOING);
		expect(describeCommandAsk("frobnicate")).toBe(FALLBACK_ASK);
	});

	it("never puts script punctuation in the sentence", () => {
		const text = describeCommandPlain("Remove-Item -Path (Join-Path $dir 'x') -Force");
		expect(text).not.toMatch(/[$()]|Join-Path/);
	});

	it("has present and request tenses", () => {
		expect(describeCommandPlainRunning("bun run test")).toBe("Running the tests");
		expect(describeCommandAsk("python -m http.server")).toBe("start a web server");
	});
});

describe("describeCommandsPlain", () => {
	it("joins up to two distinct phrases", () => {
		expect(describeCommandsPlain(["bun run test", "git status"])).toBe(
			"Ran the tests and checked what changed",
		);
	});

	it("says how many steps when there are more, or when one is unknown", () => {
		expect(describeCommandsPlain(["bun run test", "git status", "npm run build"])).toBe("Ran 3 steps");
		expect(describeCommandsPlain(["bun run test", "frobnicate"])).toBe("Ran 2 steps");
	});

	it("collapses repeats", () => {
		expect(describeCommandsPlain(["bun run test", "npm test"])).toBe("Ran the tests");
	});
});

describe("commandHint", () => {
	it("keeps the first line, squeezed and clipped to 40 characters", () => {
		const hint = commandHint(`Get-ChildItem   "C:\\Users\\ian\\Desktop\\a-very-long-folder-name"\nsecond`);
		expect(hint.length).toBeLessThanOrEqual(40);
		expect(hint.endsWith("...")).toBe(true);
		expect(hint).not.toContain("second");
		expect(commandHint("ls")).toBe("ls");
	});
});
