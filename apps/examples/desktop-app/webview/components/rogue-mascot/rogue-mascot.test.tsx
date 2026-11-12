// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentStatus, agentStatusCopy } from "./agent-status";
import { MASCOT_SVG } from "./mascot-svgs.generated";
import { variantsOf } from "@/lib/copy-matrix";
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

let hasFocus = true;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	hasFocus = true;
	vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocus);
	document.documentElement.classList.add("dark");
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	vi.restoreAllMocks();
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
		expect(mascotAspectRatio("working")).toBeCloseTo(573 / 876);
		expect(mascot?.style.height).toBe("146px");
		expect(mascot?.style.width).toBe("");
		expect(Number(mascot?.style.aspectRatio)).toBeCloseTo(573 / 876);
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
			// Height-led in every state: a size is the figure's height.
			expect(frame.h).toBeGreaterThan(frame.w);
		}
		await act(async () => root.render(<RogueMascot size={96} state="idle" />));
		const layer = container.querySelector<HTMLElement>(
			'[data-layer="current"]',
		);
		expect(layer?.style.getPropertyValue("--ra-art-width")).toBe(
			`${((1024 / 468) * 100).toFixed(4)}%`,
		);
		expect(layer?.style.getPropertyValue("--ra-art-left")).toBe(
			`${((-278 / 468) * 100).toFixed(4)}%`,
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
	it("puts the art on the dark Stage", async () => {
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
		expect(css).toContain("--ra-stage-bg: #0f1115;");
		expect(css).toContain("--ra-error-on-stage: #f0782a;");
		// No dark-theme override of any Stage token, and no inverse treatment.
		expect(css).not.toMatch(/\.dark\s*\{[^}]*--ra-/);
		expect(css).not.toMatch(/filter:\s*invert/);
	});

	it("puts no border, edge, glow, gradient or shadow behind the figure", () => {
		// Comments name the banned treatments in prose; check declarations only.
		const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
		expect(rules.match(/box-shadow\s*:[^;]*;/g) ?? []).toEqual([]);
		// Dark theme: the surface is already dark, so no plate at all.
		expect(rules).toMatch(/\.dark \.ra-stage\s*\{\s*background:\s*transparent;/);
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

	it("colours the status label only on the dark card, after the dark fill", () => {
		const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
		// Blue and orange labels are scoped to .dark (they fail on a light card).
		expect(rules).toMatch(
			/\.dark \.ra-status-module\[data-mascot-state="approval"\] \[data-testid="agent-status-title"\] \{\s*color: var\(--ra-blue/,
		);
		expect(rules).toMatch(
			/\.dark \.ra-status-module\[data-mascot-state="error"\] \[data-testid="agent-status-title"\] \{\s*color: var\(--ra-error-on-stage/,
		);
		expect(rules).not.toMatch(
			/(^|\})\s*\.ra-status-module\[data-mascot-state="(approval|error)"\] \[data-testid="agent-status-title"\] \{[^}]*color:/,
		);
		// The dark fill comes before the accent bars, so it cannot reset them.
		expect(rules.indexOf(".dark .ra-status-module {")).toBeLessThan(
			rules.indexOf('.ra-status-module[data-mascot-state="approval"] {'),
		);
	});

	it("gives a short window its height back on the welcome Stage", () => {
		expect(css).toMatch(
			/@media \(max-height: 620px\) \{\s*\.ra-welcome-hero \{\s*--ra-welcome-fig: 96px;[\s\S]*?\.ra-welcome-hero > \.ra-stage--hero \{\s*min-height: 0;/,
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
		"The AI service is busy. Waiting 3 s, then retrying (attempt 4 of 6).";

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
			"The AI service is busy. Waiting 2 s, then retrying (attempt 4 of 6).",
		);
		await act(async () => vi.advanceTimersByTime(1000));
		expect(countdownText()).toContain("Waiting 1 s");
		await act(async () => vi.advanceTimersByTime(1000));
		expect(countdownText()).toBe(
			"The AI service is busy. Retrying (attempt 4 of 6).",
		);
		// At 0 the one timer is gone and the copy never goes negative.
		expect(vi.getTimerCount()).toBe(baseline - 1);
		await act(async () => vi.advanceTimersByTime(5000));
		expect(countdownText()).toBe(
			"The AI service is busy. Retrying (attempt 4 of 6).",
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
		// A named step, so the baseline counts only timers the count-up owns.
		await act(async () =>
			root.render(<AgentStatus state="working" workingDetail="Reading files" />),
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
		const retryLabel = "The AI service is busy. Retrying.";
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

	it("puts the orange Error label on the Stage and makes the title a muted label", async () => {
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
		expect(title?.className.split(" ")).toContain("text-muted-foreground");
		expect(title?.className.split(" ")).not.toContain("text-foreground");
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
				<AgentStatus state="working" workingDetail="Working on it" />,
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
		expect(live?.textContent).toContain("Working on it");
	});

	it("shows the away figure while the agent works and the window lost focus, then crossfades back", async () => {
		vi.useFakeTimers();
		hasFocus = false;
		await act(async () =>
			root.render(<AgentStatus state="working" workingDetail="Working on it" />),
		);
		// Away only after 8 s of continuous blur.
		expect(
			container
				.querySelector('[data-testid="agent-status"]')
				?.hasAttribute("data-mascot-away"),
		).toBe(false);
		await act(async () => {
			vi.advanceTimersByTime(8000);
		});
		vi.useRealTimers();
		const module = container.querySelector('[data-testid="agent-status"]');
		expect(module?.hasAttribute("data-mascot-away")).toBe(true);
		// The away figure is a layer in the same mascot box, not a separate figure.
		expect(module?.querySelector('[data-testid="rogue-figure"]')).toBeNull();
		expect(
			module?.querySelectorAll('[data-testid="rogue-mascot"]').length,
		).toBe(1);
		expect(
			module?.querySelector('[data-layer="current"][data-away] svg.ra-away.ra-enter'),
		).not.toBeNull();
		expect(module?.textContent).toContain("Window in the background");
		// Away changes the title only; the real step stays in the detail.
		expect(
			module?.querySelector('[data-testid="agent-status-detail"]')?.textContent,
		).toBe("Working on it");
		expect(module?.textContent).not.toContain("The run is still active.");
		expect(module?.textContent).not.toContain("Working while you are away");

		hasFocus = true;
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
		});
		expect(module?.hasAttribute("data-mascot-away")).toBe(false);
		expect(module?.querySelector('[data-testid="rogue-mascot"]')).not.toBeNull();
		expect(module?.querySelector('[data-layer="current"][data-away]')).toBeNull();
	});

	it("never shows the away figure for a state other than working", async () => {
		hasFocus = false;
		await act(async () => root.render(<AgentStatus state="approval" />));
		const module = container.querySelector('[data-testid="agent-status"]');
		expect(module?.hasAttribute("data-mascot-away")).toBe(false);
		expect(module?.querySelector('[data-testid="rogue-figure"]')).toBeNull();
	});

	it("asks the owner to decide the pending call, without claiming everything is paused", async () => {
		await act(async () => root.render(<AgentStatus state="approval" />));
		expect(container.textContent).toContain("Waiting for your approval");
		expect(container.textContent).toContain(
			"Review the pending tool call below.",
		);
		expect(container.textContent).not.toMatch(/nothing runs/i);
	});

	it("takes turns between the approval wordings, one per entry into the state", async () => {
		const titles: string[] = [];
		for (let entry = 0; entry < 3; entry++) {
			await act(async () => root.render(<AgentStatus state="approval" />));
			titles.push(
				container.querySelector('[data-testid="agent-status-title"]')
					?.textContent ?? "",
			);
			await act(async () => root.render(<AgentStatus state="done" />));
		}
		expect(titles).toEqual([
			"Waiting for your approval",
			"Your call.",
			"Approval needed.",
		]);
	});

	it("uses its own plain wording, taking turns, when the run keeps repeating a call", async () => {
		const titles: string[] = [];
		for (let entry = 0; entry < 3; entry++) {
			await act(async () =>
				root.render(<AgentStatus approvalKind="loop" state="approval" />),
			);
			titles.push(
				container.querySelector('[data-testid="agent-status-title"]')
					?.textContent ?? "",
			);
			expect(container.textContent).not.toMatch(/tool call/i);
			await act(async () => root.render(<AgentStatus state="done" />));
		}
		expect(titles).toEqual([
			"I'm repeating myself",
			"Stuck in a loop.",
			"I'm going in circles.",
		]);
	});

	it("keeps every loop-guard line plain: short, ASCII, no tool-call wording", () => {
		const lines = variantsOf("loopGuard");
		expect(lines.length).toBeGreaterThanOrEqual(12);
		expect(new Set(lines.map((l) => l.id)).size).toBe(lines.length);
		for (const { title, detail } of lines) {
			expect(`${title} ${detail}`).toMatch(/^[ -~]+$/);
			expect(title.split(/\s+/).length).toBeLessThanOrEqual(8);
			expect(detail.split(/\s+/).length).toBeLessThanOrEqual(12);
			expect(`${title} ${detail}`).not.toMatch(/tool call|approve|reject/i);
		}
		expect(agentStatusCopy("approval", { approvalKind: "loop" })).toEqual({
			title: "I'm repeating myself",
			detail: "Tell me to try something else, or stop.",
		});
	});
});

describe("agentStatusCopy (copy integration v1.2)", () => {
	it("says Run finished, not Done, with the unchanged detail", () => {
		expect(agentStatusCopy("done")).toEqual({
			title: "Run finished",
			detail: "The result is above.",
		});
	});

	it("keeps approval, error and request-received copy exactly", () => {
		expect(agentStatusCopy("approval")).toEqual({
			title: "Waiting for your approval",
			detail: "Review the pending tool call below.",
		});
		expect(agentStatusCopy("error")?.title).toBe("Error");
		expect(agentStatusCopy("listening")).toEqual({
			title: "Request received",
			detail: "Taking it in.",
		});
	});

	it("never puts a spy line in approval, error or done, even if one is passed", () => {
		const line = "Tests passed. The alibi holds.";
		for (const state of ["approval", "error", "done"] as const) {
			const copy = agentStatusCopy(state, { workingDetail: line });
			expect(`${copy?.title} ${copy?.detail}`).not.toContain("alibi");
		}
	});

	it("shows the working detail for working, Stopping included", () => {
		expect(agentStatusCopy("working", { workingDetail: "Stopping" })).toEqual({
			title: "Working",
			detail: "Stopping",
		});
	});
});


describe("AgentStatus character line (copy integration v2)", () => {
	const flavorText = () =>
		container.querySelector('[data-testid="agent-status-flavor"]')?.textContent;

	afterEach(() => {
		window.localStorage.removeItem("rogue.characterLines");
	});

	it("keeps Stopping in the detail while the window is away", async () => {
		vi.useFakeTimers();
		hasFocus = false;
		await act(async () =>
			root.render(<AgentStatus state="working" workingDetail="Stopping" />),
		);
		await act(async () => {
			vi.advanceTimersByTime(8000);
		});
		vi.useRealTimers();
		expect(
			container.querySelector('[data-testid="agent-status-title"]')?.textContent,
		).toBe("Window in the background");
		expect(
			container.querySelector('[data-testid="agent-status-detail"]')?.textContent,
		).toBe("Stopping");
	});

	it("done is plain unless the caller earned its line", async () => {
		await act(async () => root.render(<AgentStatus state="done" />));
		expect(flavorText()).toBeUndefined();
	});

	it("done shows an earned line, outside the live region and hidden", async () => {
		await act(async () =>
			root.render(<AgentStatus flavor="You have the last word." state="done" />),
		);
		expect(flavorText()).toBe("You have the last word.");
		const flavor = container.querySelector('[data-testid="agent-status-flavor"]');
		expect(flavor?.getAttribute("aria-hidden")).toBe("true");
		expect(flavor?.closest("[aria-live]")).toBeNull();
		expect(
			container.querySelector('[data-testid="agent-status-detail"]')?.textContent,
		).toBe("The result is above.");
	});

	it("shows an earned quip only while working", async () => {
		await act(async () =>
			root.render(
				<AgentStatus flavor="The past has paperwork." state="working" workingDetail="Checking the saved history." />,
			),
		);
		expect(flavorText()).toBe("The past has paperwork.");
	});

	it.each(["approval", "error", "listening", "idle"] as const)(
		"never shows a line in %s",
		async (state) => {
			await act(async () =>
				root.render(<AgentStatus flavor="The past has paperwork." state={state} />),
			);
			expect(flavorText()).toBeUndefined();
		},
	);

	it("is hidden when Character lines is switched off", async () => {
		window.localStorage.setItem("rogue.characterLines", "off");
		await act(async () =>
			root.render(<AgentStatus flavor="You have the last word." state="done" />),
		);
		expect(flavorText()).toBeUndefined();
	});

	it("cannot be selected or copied with the transcript", async () => {
		await act(async () =>
			root.render(
				<AgentStatus flavor="The past has paperwork." state="working" workingDetail="Checking the saved history." />,
			),
		);
		const flavor = container.querySelector('[data-testid="agent-status-flavor"]');
		expect(flavor?.className).toContain("select-none");
		expect(flavor?.className).not.toContain("truncate");
	});

	it("is suppressed, never ellipsized, when it would be cut off", async () => {
		const scroll = vi
			.spyOn(HTMLElement.prototype, "scrollWidth", "get")
			.mockReturnValue(400);
		const client = vi
			.spyOn(HTMLElement.prototype, "clientWidth", "get")
			.mockReturnValue(120);
		const exposed = vi.fn();
		vi.useFakeTimers();
		try {
			await act(async () =>
				root.render(
					<AgentStatus flavor="The past has paperwork." onFlavorExposed={exposed} state="working" workingDetail="Checking the saved history." />,
				),
			);
			const flavor = container.querySelector('[data-testid="agent-status-flavor"]');
			expect(flavor?.getAttribute("data-suppressed")).toBe("true");
			expect(flavor?.className).toContain("invisible");
			await act(async () => {
				vi.advanceTimersByTime(5000);
			});
			// A suppressed line is never counted as shown.
			expect(exposed).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
			scroll.mockRestore();
			client.mockRestore();
		}
	});

	it("counts as shown only after 1.5 s with the window focused", async () => {
		const exposed = vi.fn();
		vi.useFakeTimers();
		try {
			await act(async () =>
				root.render(
					<AgentStatus flavor="The past has paperwork." onFlavorExposed={exposed} state="working" workingDetail="Checking the saved history." />,
				),
			);
			await act(async () => {
				vi.advanceTimersByTime(1400);
			});
			expect(exposed).not.toHaveBeenCalled();
			await act(async () => {
				vi.advanceTimersByTime(200);
			});
			expect(exposed).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not count while the window is not focused", async () => {
		const exposed = vi.fn();
		hasFocus = false;
		vi.useFakeTimers();
		try {
			await act(async () =>
				root.render(
					<AgentStatus flavor="The past has paperwork." onFlavorExposed={exposed} state="working" workingDetail="Checking the saved history." />,
				),
			);
			await act(async () => {
				vi.advanceTimersByTime(3000);
			});
			expect(exposed).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("is cut at once when approval arrives", async () => {
		await act(async () =>
			root.render(
				<AgentStatus flavor="The past has paperwork." state="working" workingDetail="Checking the saved history." />,
			),
		);
		expect(flavorText()).toBe("The past has paperwork.");
		await act(async () =>
			root.render(<AgentStatus flavor="The past has paperwork." state="approval" />),
		);
		expect(flavorText()).toBeUndefined();
	});

	it("is hidden under a provider retry countdown", async () => {
		await act(async () =>
			root.render(
				<AgentStatus
					flavor="The past has paperwork."
					retryCountdown={{ label: "x", wait: { attempt: 1, maxAttempts: 3, delayMs: 5000 }, receivedAt: Date.now() } as never}
					state="working"
					workingDetail="The AI service is busy."
				/>,
			),
		);
		expect(flavorText()).toBeUndefined();
	});
});
