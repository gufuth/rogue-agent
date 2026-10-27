// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentStatus, agentStatusCopy } from "./agent-status";
import { MASCOT_SVG } from "./mascot-svgs.generated";
import { ROGUE_MASCOT_STATES } from "@/lib/rogue-mascot-state";
import {
	MASCOT_ARTBOARD,
	MASCOT_FRAME,
	mascotAspectRatio,
	RogueMascot,
} from "./rogue-mascot";
import { RogueStage } from "./rogue-stage";

let container: HTMLDivElement;
let root: Root;

function parsedSvg(markup: string): string {
	const template = document.createElement("template");
	template.innerHTML = markup.trim();
	return template.content.querySelector("svg")?.outerHTML ?? "";
}

function renderedSvg(): string {
	return (
		container.querySelector('[data-layer="current"] > svg')?.outerHTML ?? ""
	);
}

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	document.documentElement.classList.add("dark");
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.documentElement.classList.remove("dark");
});

describe("RogueMascot", () => {
	it("renders the same black art in dark and light themes", async () => {
		await act(async () => root.render(<RogueMascot state="working" />));
		const mascot = container.querySelector('[data-testid="rogue-mascot"]');
		expect(mascot?.hasAttribute("data-theme")).toBe(false);
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.working));

		await act(async () => {
			document.documentElement.classList.remove("dark");
			await Promise.resolve();
		});
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.working));
		expect(renderedSvg()).not.toContain("inverse");
	});

	it("sizes the box from the art's own viewBox so the feet sit on its base", async () => {
		await act(async () =>
			root.render(<RogueMascot size={146} state="working" />),
		);
		const mascot = container.querySelector<HTMLElement>(
			'[data-testid="rogue-mascot"]',
		);
		expect(mascotAspectRatio("working")).toBeCloseTo(820 / 425);
		expect(mascot?.style.width).toBe("146px");
		expect(mascot?.style.height).toBe("");
		expect(Number(mascot?.style.aspectRatio)).toBeCloseTo(820 / 425);
	});

	it("frames each pose inside the art's own artboard without editing the art", async () => {
		for (const state of ROGUE_MASCOT_STATES) {
			const frame = MASCOT_FRAME[state];
			const viewBox = /viewBox="([^"]+)"/.exec(MASCOT_SVG[state])?.[1];
			expect(viewBox).toBe(`0 0 ${MASCOT_ARTBOARD} ${MASCOT_ARTBOARD}`);
			expect(frame.x).toBeGreaterThanOrEqual(0);
			expect(frame.y).toBeGreaterThanOrEqual(0);
			expect(frame.x + frame.w).toBeLessThanOrEqual(MASCOT_ARTBOARD);
			expect(frame.y + frame.h).toBeLessThanOrEqual(MASCOT_ARTBOARD);
			// Width-led in every state, so "100%" sizes the status bay by width.
			expect(frame.w).toBeGreaterThanOrEqual(frame.h);
		}
		await act(async () => root.render(<RogueMascot size={96} state="idle" />));
		const layer = container.querySelector<HTMLElement>(
			'[data-layer="current"]',
		);
		expect(layer?.style.getPropertyValue("--ra-art-width")).toBe(
			`${((1024 / 771) * 100).toFixed(4)}%`,
		);
		expect(layer?.style.getPropertyValue("--ra-art-left")).toBe(
			`${((-117 / 771) * 100).toFixed(4)}%`,
		);
		// The markup inside the layer is still the file, byte for byte.
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.idle));
	});

	it("is decorative by default and labelled only when asked", async () => {
		await act(async () => root.render(<RogueMascot state="idle" />));
		const mascot = container.querySelector('[data-testid="rogue-mascot"]');
		expect(mascot?.getAttribute("aria-hidden")).toBe("true");
		expect(mascot?.getAttribute("role")).toBeNull();

		await act(async () =>
			root.render(<RogueMascot label="Rogue Agent is idle" state="idle" />),
		);
		expect(mascot?.getAttribute("aria-hidden")).toBeNull();
		expect(mascot?.getAttribute("role")).toBe("img");
		expect(mascot?.getAttribute("aria-label")).toBe("Rogue Agent is idle");
	});

	it("swaps the art on a state change without an extra layer under reduced motion", async () => {
		// jsdom has no matchMedia, which the mascot treats as reduced motion.
		await act(async () => root.render(<RogueMascot state="idle" />));
		await act(async () => root.render(<RogueMascot state="error" />));
		const mascot = container.querySelector('[data-testid="rogue-mascot"]');
		expect(mascot?.getAttribute("data-state")).toBe("error");
		expect(mascot?.hasAttribute("data-reduced-motion")).toBe(true);
		expect(container.querySelectorAll(".rogue-mascot__layer")).toHaveLength(1);
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.error));
	});
});

describe("RogueStage", () => {
	it("puts the black art on the pale Stage in the dark theme", async () => {
		await act(async () =>
			root.render(<RogueStage state="idle" variant="hero" />),
		);
		const stage = container.querySelector('[data-testid="rogue-stage"]');
		expect(stage?.className).toContain("ra-stage--hero");
		expect(stage?.getAttribute("data-mascot-state")).toBe("idle");
		expect(stage?.querySelector('[data-testid="rogue-mascot"]')).not.toBeNull();
		expect(renderedSvg()).toBe(parsedSvg(MASCOT_SVG.idle));
	});

	it("shows the Stage error label only for the error state, hidden from assistive tech", async () => {
		await act(async () =>
			root.render(<RogueStage showErrorLabel state="working" />),
		);
		expect(
			container.querySelector('[data-testid="rogue-stage-error-label"]'),
		).toBeNull();

		await act(async () =>
			root.render(<RogueStage showErrorLabel state="error" />),
		);
		const label = container.querySelector(
			'[data-testid="rogue-stage-error-label"]',
		);
		expect(label?.textContent).toBe("Error");
		expect(label?.className).toContain("ra-stage__error-label");
		expect(label?.getAttribute("aria-hidden")).toBe("true");
	});
});

describe("Stage CSS", () => {
	const css = readFileSync(join(__dirname, "rogue-mascot.css"), "utf8");

	it("keeps the Stage, its ink and the error orange theme-independent", () => {
		expect(css).toContain("--ra-stage-bg: #f3f5f7;");
		expect(css).toContain("--ra-error-on-stage: #b65008;");
		// No dark-theme override of any Stage token, and no inverse treatment.
		expect(css).not.toMatch(/\.dark\s*\{[^}]*--ra-/);
		expect(css).not.toMatch(/filter:\s*invert/);
	});

	it("allows only the faint inset edge on the Stage, no glow, gradient or other shadow", () => {
		// Comments name the banned treatments in prose; check declarations only.
		const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
		const boxShadows = rules.match(/box-shadow\s*:[^;]*;/g) ?? [];
		expect(boxShadows).toEqual([
			"box-shadow: inset 0 0 0 1px rgb(15 17 21 / 0.08);",
		]);
		// The one allowed edge sits on the base .ra-stage rule.
		const stageRule = rules.match(/\.ra-stage\s*\{[^}]*\}/)?.[0] ?? "";
		expect(stageRule).toContain(boxShadows[0]);
		expect(rules).not.toMatch(/drop-shadow|text-shadow|outline\s*:/);
		expect(rules).not.toMatch(/gradient\s*\(/);
		expect(rules).not.toMatch(/glow/i);
	});

	it("never animates the Stage and stops all motion under reduced motion", () => {
		const stageRules = css.match(/\.ra-stage[^{]*\{[^}]*\}/g) ?? [];
		for (const rule of stageRules) {
			expect(rule).not.toMatch(/animation:(?!\s*none)/);
		}
		const reduced = css.slice(css.indexOf("prefers-reduced-motion: reduce"));
		expect(reduced).toContain(".ra-stage *");
		expect(reduced).toContain(".ra-status-module *");
	});

	it("gives a short window its height back on the welcome Stage", () => {
		expect(css).toMatch(
			/@media \(max-height: 620px\) \{\s*\.ra-welcome-hero \.ra-stage--hero \{\s*min-height: 0;/,
		);
	});
});

describe("AgentStatus provider retry countdown", () => {
	const wait = {
		phase: "started" as const,
		attempt: 4,
		maxAttempts: 6,
		delayMs: 3000,
	};
	const label =
		"Provider is slow to respond. Waiting 3 s, then retrying (attempt 4 of 6).";

	afterEach(() => {
		vi.useRealTimers();
	});

	function countdownText(): string | null | undefined {
		return container.querySelector('[data-testid="agent-status-countdown"]')
			?.textContent;
	}

	it("counts the seconds down from the receive time, stops at 0, and clears its timer", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(10_000);
		const countdown = { wait, receivedAt: 10_000, label };
		await act(async () =>
			root.render(
				<AgentStatus
					retryCountdown={countdown}
					state="working"
					workingDetail={label}
				/>,
			),
		);
		const baseline = vi.getTimerCount();
		expect(countdownText()).toBe(label);
		expect(baseline).toBeGreaterThanOrEqual(1);
		// The live region gets the wait once; the ticking copy is hidden from it.
		expect(
			container
				.querySelector('[data-testid="agent-status-countdown"]')
				?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(container.querySelector(".sr-only")?.textContent).toBe(label);

		await act(async () => vi.advanceTimersByTime(1000));
		expect(countdownText()).toBe(
			"Provider is slow to respond. Waiting 2 s, then retrying (attempt 4 of 6).",
		);
		await act(async () => vi.advanceTimersByTime(1000));
		expect(countdownText()).toContain("Waiting 1 s");
		await act(async () => vi.advanceTimersByTime(1000));
		expect(countdownText()).toBe(
			"Provider is slow to respond. Retrying (attempt 4 of 6).",
		);
		// At 0 the one timer is gone and the copy never goes negative.
		expect(vi.getTimerCount()).toBe(baseline - 1);
		await act(async () => vi.advanceTimersByTime(5000));
		expect(countdownText()).toBe(
			"Provider is slow to respond. Retrying (attempt 4 of 6).",
		);
	});

	it("starts from the receive time, not from when the strip mounted", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(12_000);
		await act(async () =>
			root.render(
				<AgentStatus
					retryCountdown={{ wait, receivedAt: 10_000, label }}
					state="working"
					workingDetail={label}
				/>,
			),
		);
		expect(countdownText()).toContain("Waiting 1 s");
	});

	it("drops its timer when the wait clears", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(10_000);
		await act(async () =>
			root.render(<AgentStatus state="working" workingDetail="Thinking" />),
		);
		const withoutCountdown = vi.getTimerCount();
		await act(async () =>
			root.render(
				<AgentStatus
					retryCountdown={{ wait, receivedAt: 10_000, label }}
					state="working"
					workingDetail={label}
				/>,
			),
		);
		expect(vi.getTimerCount()).toBe(withoutCountdown + 1);
		await act(async () =>
			root.render(<AgentStatus state="working" workingDetail="Thinking" />),
		);
		expect(vi.getTimerCount()).toBe(withoutCountdown);
		expect(countdownText()).toBeUndefined();
		expect(
			container.querySelector('[data-testid="agent-status-detail"]')
				?.textContent,
		).toBe("Thinking");
	});

	it("keeps the static wait when the countdown does not apply", async () => {
		vi.useFakeTimers();
		await act(async () =>
			root.render(
				<AgentStatus
					retryCountdown={{ wait, receivedAt: Date.now(), label }}
					state="approval"
				/>,
			),
		);
		expect(countdownText()).toBeUndefined();
	});
});

describe("AgentStatus still-thinking count-up (build 19)", () => {
	const notice = { phase: "started" as const, elapsedMs: 90_000 };
	const label = "Still thinking: 90 seconds, no output yet. Stop it any time.";

	afterEach(() => {
		vi.useRealTimers();
	});

	function thinkingText(): string | null | undefined {
		return container.querySelector('[data-testid="agent-status-thinking"]')
			?.textContent;
	}

	it("counts the seconds up from the receive time and drops its timer when cleared", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(10_000);
		await act(async () =>
			root.render(<AgentStatus state="working" workingDetail="Thinking" />),
		);
		const withoutWatch = vi.getTimerCount();
		await act(async () =>
			root.render(
				<AgentStatus
					reasoningRunaway={{ notice, receivedAt: 10_000, label }}
					state="working"
					workingDetail={label}
				/>,
			),
		);
		expect(vi.getTimerCount()).toBe(withoutWatch + 1);
		expect(thinkingText()).toBe(label);
		expect(
			container
				.querySelector('[data-testid="agent-status-thinking"]')
				?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(container.querySelector(".sr-only")?.textContent).toBe(label);
		await act(async () => vi.advanceTimersByTime(3000));
		expect(thinkingText()).toBe(
			"Still thinking: 93 seconds, no output yet. Stop it any time.",
		);
		await act(async () =>
			root.render(<AgentStatus state="working" workingDetail="Writing" />),
		);
		expect(vi.getTimerCount()).toBe(withoutWatch);
		expect(thinkingText()).toBeUndefined();
		expect(
			container.querySelector('[data-testid="agent-status-detail"]')
				?.textContent,
		).toBe("Writing");
	});

	it("shows the provider's token count when there is one", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(10_000);
		await act(async () =>
			root.render(
				<AgentStatus
					reasoningRunaway={{
						notice: { ...notice, reasoningTokens: 7_000 },
						receivedAt: 10_000,
						label,
					}}
					state="working"
					workingDetail={label}
				/>,
			),
		);
		expect(thinkingText()).toBe(
			"Still thinking: 90 seconds, 7,000 reasoning tokens, no output yet. Stop it any time.",
		);
	});

	it("gives way to a provider retry countdown", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(10_000);
		const retryLabel = "Provider is slow to respond. Retrying.";
		await act(async () =>
			root.render(
				<AgentStatus
					reasoningRunaway={{ notice, receivedAt: 10_000, label }}
					retryCountdown={{
						wait: { phase: "started" },
						receivedAt: 10_000,
						label: retryLabel,
					}}
					state="working"
					workingDetail={retryLabel}
				/>,
			),
		);
		expect(thinkingText()).toBeUndefined();
		expect(
			container.querySelector('[data-testid="agent-status-countdown"]')
				?.textContent,
		).toBe(retryLabel);
	});

	it("is not shown outside working or listening", async () => {
		await act(async () =>
			root.render(
				<AgentStatus
					reasoningRunaway={{ notice, receivedAt: Date.now(), label }}
					state="approval"
				/>,
			),
		);
		expect(thinkingText()).toBeUndefined();
	});
});

describe("AgentStatus", () => {
	it("renders nothing for idle", async () => {
		await act(async () => root.render(<AgentStatus state="idle" />));
		expect(container.innerHTML).toBe("");
		expect(agentStatusCopy("idle")).toBeNull();
	});

	it("puts the orange Error label on the Stage and keeps the panel text neutral", async () => {
		await act(async () =>
			root.render(<AgentStatus recoveryInBanner state="error" />),
		);
		const module = container.querySelector('[data-testid="agent-status"]');
		expect(module?.className).toContain("ra-status-module");
		expect(module?.getAttribute("data-mascot-state")).toBe("error");
		const stageLabel = module?.querySelector(
			'.ra-stage [data-testid="rogue-stage-error-label"]',
		);
		expect(stageLabel?.className).toContain("ra-stage__error-label");
		const title = container.querySelector('[data-testid="agent-status-title"]');
		expect(title?.textContent).toBe("Error");
		expect(title?.className).toContain("text-foreground");
		expect(title?.className).not.toContain("error-label");
		const detail = container.querySelector(
			'[data-testid="agent-status-detail"]',
		);
		expect(detail?.className).not.toContain("error-label");
		expect(detail?.textContent).toContain("notice below");
		// The mascot is hidden from assistive tech; the live text carries state.
		expect(
			container
				.querySelector('[data-testid="rogue-mascot"]')
				?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(container.querySelector('[role="status"]')).not.toBeNull();
	});

	it("gives the wide Working pose its own bay and the live text the right panel", async () => {
		await act(async () =>
			root.render(
				<AgentStatus state="working" workingDetail="Running a tool" />,
			),
		);
		const module = container.querySelector('[data-testid="agent-status"]');
		expect(module?.getAttribute("data-mascot-state")).toBe("working");
		const stage = module?.querySelector(".ra-stage--status");
		expect(stage?.querySelector('[data-testid="rogue-mascot"]')).not.toBeNull();
		const live = module?.querySelector(
			'.ra-status-module__content [role="status"]',
		);
		expect(live?.getAttribute("aria-live")).toBe("polite");
		expect(live?.textContent).toContain("Running a tool");
	});

	it("tells the owner nothing runs until they decide", async () => {
		await act(async () => root.render(<AgentStatus state="approval" />));
		expect(container.textContent).toContain("Waiting for your approval");
		expect(container.textContent).toContain("Approve or Reject");
	});
});
