// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TemporaryChatToggle } from "@/components/temporary-chat-toggle";
import {
	armTemporaryChat,
	consumeTemporaryForNewSession,
	isTemporaryArmed,
	isTemporarySession,
	markTemporarySession,
	resetTemporaryChat,
} from "./temporary-chat";

beforeEach(() => resetTemporaryChat());

describe("Temporary chat (wave 22)", () => {
	it("arming applies to exactly one new session, then switches itself off", () => {
		armTemporaryChat(true);
		expect(isTemporaryArmed()).toBe(true);
		expect(consumeTemporaryForNewSession()).toBe(true);
		expect(isTemporaryArmed()).toBe(false);
		expect(consumeTemporaryForNewSession()).toBe(false);
	});

	it("remembers which sessions were started temporary", () => {
		markTemporarySession("s1");
		expect(isTemporarySession("s1")).toBe(true);
		expect(isTemporarySession("s2")).toBe(false);
	});

	it("the session start carries the flag to the helper (source guard on the wiring)", () => {
		const hook = readFileSync(join(__dirname, "../hooks/use-chat-session.ts"), "utf8");
		expect(hook).toMatch(/temporaryChat:\s*temporary/);
		expect(hook).toMatch(/consumeTemporaryForNewSession\(\)/);
		const schema = readFileSync(join(__dirname, "./chat-schema.ts"), "utf8");
		expect(schema).toMatch(/temporaryChat:\s*z\.boolean\(\)\.optional\(\)/);
	});
});

describe("Temporary chat switch", () => {
	let container: HTMLDivElement;
	let root: Root;
	beforeEach(() => {
		Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});
	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
	});

	it("clicking arms it and says what it does", async () => {
		await act(async () => root.render(<TemporaryChatToggle sessionId={undefined} />));
		const b = container.querySelector<HTMLButtonElement>('[aria-label="Temporary chat"]');
		expect(b).toBeTruthy();
		expect(b?.getAttribute("aria-pressed")).toBe("false");
		await act(async () => b?.click());
		expect(isTemporaryArmed()).toBe(true);
		expect(container.textContent).toMatch(/not remembered/i);
	});

	it("a started temporary chat shows the label and cannot be switched", async () => {
		markTemporarySession("s9");
		await act(async () => root.render(<TemporaryChatToggle sessionId="s9" />));
		expect(container.textContent).toMatch(/temporary chat/i);
		const b = container.querySelector<HTMLButtonElement>('[aria-label="Temporary chat"]');
		expect(b?.disabled).toBe(true);
	});

	it("a started ordinary chat hides the switch", async () => {
		await act(async () => root.render(<TemporaryChatToggle sessionId="s5" />));
		expect(container.querySelector('[aria-label="Temporary chat"]')).toBeNull();
	});
});
