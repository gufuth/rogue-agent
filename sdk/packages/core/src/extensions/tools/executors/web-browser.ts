/**
 * Browser Executor
 *
 * Drives a real browser for the `browser` tool: pages that need JavaScript,
 * clicking, typing and screenshots. Rogue Agent addition (not in upstream).
 *
 * How it works: it starts the Microsoft Edge (or Chrome / Brave) that is already
 * installed, in its own private profile folder, and talks to it over the
 * DevTools protocol on a local WebSocket. Nothing is downloaded or bundled and
 * Node.js is not needed.
 *
 * Safety:
 *  - every page the browser loads is checked by the same address guard as
 *    fetch_web_content (no localhost, private networks, metadata addresses,
 *    file: or credentials in URLs), including redirects and link clicks,
 *  - downloads are refused,
 *  - the agent never types into password fields (the user can do that in
 *    visible mode),
 *  - page text comes back wrapped as untrusted web content,
 *  - the browser profile is private to Rogue Agent, not the user's own.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolContext } from "@cline/shared";
import { resolveClineDataDir } from "@cline/shared/storage";
import type { BrowserInput } from "../schemas";
import type { BrowserExecutor } from "../types";
import {
	checkWebUrl,
	type HostResolver,
	WebSafetyError,
	WebSourceLedger,
	wrapUntrusted,
} from "./web-safety";

export interface BrowserExecutorOptions {
	/** Path to msedge.exe / chrome.exe / brave.exe. Default: auto-detect; env ROGUE_BROWSER_PATH wins. */
	browserPath?: string;
	/** Private profile folder. Default `<data dir>/browser-profile`. */
	profileDir?: string;
	/** Where screenshots are written. Default `<temp>/rogue-browser`. */
	screenshotDir?: string;
	/** Per command timeout. @default 20000 */
	timeoutMs?: number;
	/** Close the browser after this long without use. @default 300000 */
	idleMs?: number;
	/** Characters of page text returned by a snapshot. @default 6000 */
	maxTextChars?: number;
	sourceLedger?: WebSourceLedger;
	resolver?: HostResolver;
	/** Test hook: replace the process launcher. */
	launch?: (exe: string, args: string[]) => ChildProcess;
}

const CANDIDATE_PATHS = [
	"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
	"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
];

export function findBrowserPath(
	env: NodeJS.ProcessEnv = process.env,
	exists: (p: string) => boolean = existsSync,
): string | undefined {
	const fromEnv = env.ROGUE_BROWSER_PATH?.trim();
	if (fromEnv && exists(fromEnv)) return fromEnv;
	const local = env.LOCALAPPDATA;
	const extra = local
		? [
				join(local, "Microsoft\\Edge\\Application\\msedge.exe"),
				join(local, "Google\\Chrome\\Application\\chrome.exe"),
			]
		: [];
	return [...CANDIDATE_PATHS, ...extra].find((p) => exists(p));
}

const KEYS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
	Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
	Tab: { key: "Tab", code: "Tab", vk: 9 },
	Escape: { key: "Escape", code: "Escape", vk: 27 },
	Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
	ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
	ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
	PageDown: { key: "PageDown", code: "PageDown", vk: 34 },
	PageUp: { key: "PageUp", code: "PageUp", vk: 33 },
	Space: { key: " ", code: "Space", vk: 32, text: " " },
};

/** Runs in the page. Numbers the visible interactive elements and returns the page text. */
const SNAPSHOT_SCRIPT = (maxText: number) => `(() => {
  document.querySelectorAll('[data-ra-ref]').forEach(e => e.removeAttribute('data-ra-ref'));
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[contenteditable=""],[contenteditable=true]';
  const out = []; let n = 0; let more = false;
  for (const e of document.querySelectorAll(sel)) {
    if (!vis(e)) continue;
    if (n >= 120) { more = true; break; }
    n++; e.setAttribute('data-ra-ref', String(n));
    const tag = e.tagName.toLowerCase(); const type = e.getAttribute('type') || '';
    const raw = e.getAttribute('aria-label') || e.innerText || (type === 'password' ? '' : e.value) || e.getAttribute('placeholder') || e.getAttribute('title') || e.getAttribute('name') || '';
    const label = String(raw).replace(/\\s+/g, ' ').trim().slice(0, 80);
    const href = tag === 'a' ? String(e.href || '').slice(0, 160) : '';
    out.push('[' + n + '] ' + tag + (type ? '(' + type + ')' : '') + ' "' + label + '"' + (href ? ' -> ' + href : ''));
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, ${maxText});
  return JSON.stringify({ title: document.title, url: location.href, text, elements: out, more });
})()`;

const INIT_SCRIPT = `(() => { window.open = (u) => { if (u) location.href = u; return null; };
  document.addEventListener('click', e => { const a = e.target && e.target.closest && e.target.closest('a[target]'); if (a) a.removeAttribute('target'); }, true); })();`;

type Pending = {
	resolve: (v: unknown) => void;
	reject: (e: Error) => void;
	timer: ReturnType<typeof setTimeout>;
};

class CdpSession {
	private ws: WebSocket;
	private nextId = 1;
	private pending = new Map<number, Pending>();
	private listeners = new Map<string, Array<(params: any) => void>>();
	closed = false;

	private constructor(ws: WebSocket, private timeoutMs: number) {
		this.ws = ws;
		ws.addEventListener("message", (ev: MessageEvent) => {
			let msg: any;
			try {
				msg = JSON.parse(String(ev.data));
			} catch {
				return;
			}
			if (msg.id !== undefined) {
				const p = this.pending.get(msg.id);
				if (!p) return;
				this.pending.delete(msg.id);
				clearTimeout(p.timer);
				if (msg.error) p.reject(new Error(msg.error.message ?? "browser error"));
				else p.resolve(msg.result);
			} else if (msg.method) {
				for (const l of this.listeners.get(msg.method) ?? []) l(msg.params);
			}
		});
		const fail = () => {
			this.closed = true;
			for (const [, p] of this.pending) {
				clearTimeout(p.timer);
				p.reject(new Error("the browser window was closed"));
			}
			this.pending.clear();
		};
		ws.addEventListener("close", fail);
		ws.addEventListener("error", fail);
	}

	static connect(url: string, timeoutMs: number): Promise<CdpSession> {
		return new Promise((resolve, reject) => {
			const ws = new WebSocket(url);
			const timer = setTimeout(() => {
				try {
					ws.close();
				} catch {}
				reject(new Error("timed out connecting to the browser"));
			}, timeoutMs);
			ws.addEventListener("open", () => {
				clearTimeout(timer);
				resolve(new CdpSession(ws, timeoutMs));
			});
			ws.addEventListener("error", () => {
				clearTimeout(timer);
				reject(new Error("could not connect to the browser"));
			});
		});
	}

	send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
		if (this.closed) return Promise.reject(new Error("the browser window was closed"));
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`browser command ${method} timed out`));
			}, this.timeoutMs);
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	on(method: string, fn: (params: any) => void): void {
		const list = this.listeners.get(method) ?? [];
		list.push(fn);
		this.listeners.set(method, list);
	}

	close(): void {
		this.closed = true;
		try {
			this.ws.close();
		} catch {}
	}
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createBrowserExecutor(
	options: BrowserExecutorOptions = {},
): BrowserExecutor {
	const timeoutMs = options.timeoutMs ?? 20000;
	const idleMs = options.idleMs ?? 300_000;
	const maxText = options.maxTextChars ?? 6000;
	const ledger = options.sourceLedger ?? new WebSourceLedger();

	let child: ChildProcess | undefined;
	let cdp: CdpSession | undefined;
	let visibleMode = false;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	let queue: Promise<unknown> = Promise.resolve();

	const profileDir = (): string => {
		if (options.profileDir) return options.profileDir;
		try {
			return join(resolveClineDataDir(), "browser-profile");
		} catch {
			return join(tmpdir(), "rogue-browser-profile");
		}
	};

	const shutdown = (): void => {
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = undefined;
		try {
			cdp?.close();
		} catch {}
		cdp = undefined;
		const proc = child;
		child = undefined;
		if (proc && proc.exitCode === null) {
			try {
				proc.kill();
			} catch {}
		}
	};

	const touch = (): void => {
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = setTimeout(shutdown, idleMs);
		idleTimer.unref?.();
	};

	if (typeof process !== "undefined" && typeof process.once === "function") {
		process.once("exit", shutdown);
	}

	async function guardUrl(raw: string): Promise<URL> {
		return (await checkWebUrl(raw, options.resolver)).url;
	}

	async function start(visible: boolean): Promise<CdpSession> {
		if (cdp && !cdp.closed && child && child.exitCode === null && visible === visibleMode) {
			return cdp;
		}
		shutdown();
		const exe = findBrowserPath();
		if (!exe) {
			throw new Error(
				"No supported browser found. Install Microsoft Edge, Chrome or Brave, or set ROGUE_BROWSER_PATH to its .exe.",
			);
		}
		const dir = profileDir();
		mkdirSync(dir, { recursive: true });
		const portFile = join(dir, "DevToolsActivePort");
		try {
			rmSync(portFile, { force: true });
		} catch {}
		const args = [
			"--remote-debugging-port=0",
			"--remote-debugging-address=127.0.0.1",
			`--user-data-dir=${dir}`,
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-notifications",
			"--deny-permission-prompts",
			...(visible ? [] : ["--headless=new", "--hide-scrollbars"]),
			"about:blank",
		];
		child = options.launch
			? options.launch(exe, args)
			: spawn(exe, args, { stdio: "ignore", windowsHide: !visible });
		child.on("exit", () => {
			if (cdp) cdp.closed = true;
		});
		const started = Date.now();
		let port = "";
		while (Date.now() - started < 15000) {
			if (child.exitCode !== null) {
				throw new Error("the browser exited while starting");
			}
			if (existsSync(portFile)) {
				const first = readFileSync(portFile, "utf8").split(/\r?\n/)[0]?.trim();
				if (first && /^\d+$/.test(first)) {
					port = first;
					break;
				}
			}
			await sleep(150);
		}
		if (!port) {
			shutdown();
			throw new Error("the browser did not open its control port in time");
		}
		const targets = (await (
			await fetch(`http://127.0.0.1:${port}/json/list`)
		).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
		const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
		if (!page?.webSocketDebuggerUrl) throw new Error("the browser has no page to control");
		const session = await CdpSession.connect(page.webSocketDebuggerUrl, timeoutMs);
		await session.send("Page.enable");
		await session.send("Runtime.enable");
		await session.send("Page.addScriptToEvaluateOnNewDocument", { source: INIT_SCRIPT });
		await session.send("Page.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
		session.on("Page.javascriptDialogOpening", () => {
			session.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
		});
		// Every document the browser is about to load goes through the address guard.
		await session.send("Fetch.enable", {
			patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }],
		});
		session.on("Fetch.requestPaused", async (p: { requestId: string; request: { url: string } }) => {
			const url = p.request.url;
			if (url.startsWith("about:") || url.startsWith("chrome-error:")) {
				session.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
				return;
			}
			try {
				await guardUrl(url);
				await session.send("Fetch.continueRequest", { requestId: p.requestId });
			} catch {
				session
					.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" })
					.catch(() => {});
			}
		});
		cdp = session;
		visibleMode = visible;
		return session;
	}

	async function evalJs<T = unknown>(session: CdpSession, expression: string): Promise<T> {
		const r = await session.send<{
			result: { value?: T };
			exceptionDetails?: { text?: string };
		}>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? "page script failed");
		return r.result.value as T;
	}

	async function settle(session: CdpSession): Promise<void> {
		const started = Date.now();
		await sleep(250);
		while (Date.now() - started < 8000) {
			try {
				if ((await evalJs<string>(session, "document.readyState")) === "complete") break;
			} catch {
				// the page is mid navigation
			}
			await sleep(150);
		}
		await sleep(250);
	}

	async function snapshot(session: CdpSession, context: AgentToolContext): Promise<string> {
		const raw = await evalJs<string>(session, SNAPSHOT_SCRIPT(maxText));
		const snap = JSON.parse(raw) as {
			title: string;
			url: string;
			text: string;
			elements: string[];
			more: boolean;
		};
		if (snap.url.startsWith("http")) {
			ledger.add(context.sessionId, {
				url: snap.url,
				title: snap.title,
				fetchedAt: new Date().toISOString(),
				kind: "page",
				sha256: createHash("sha256").update(snap.text).digest("hex"),
			});
		}
		const body = [
			`Title: ${snap.title || "(none)"}`,
			`URL: ${snap.url}`,
			"",
			"Page text:",
			snap.text || "(no visible text)",
			"",
			"Interactive elements (use the number as ref):",
			snap.elements.length ? snap.elements.join("\n") : "(none found)",
			snap.more ? "(more elements exist; scroll and take a new snapshot)" : "",
		].join("\n");
		return `${wrapUntrusted(body, snap.url)}\n${ledger.render(context.sessionId, 10)}`;
	}

	async function run(input: BrowserInput, context: AgentToolContext): Promise<string> {
		if (input.action === "close") {
			shutdown();
			return "Browser closed.";
		}
		const session = await start(input.visible === true);
		touch();
		switch (input.action) {
			case "open": {
				if (!input.url) throw new Error("open needs a url");
				let url: URL;
				try {
					url = await guardUrl(input.url);
				} catch (e) {
					if (e instanceof WebSafetyError) throw new Error(e.message);
					throw e;
				}
				const nav = await session.send<{ errorText?: string }>("Page.navigate", {
					url: url.toString(),
				});
				if (nav.errorText) {
					throw new Error(
						nav.errorText === "net::ERR_BLOCKED_BY_CLIENT"
							? "Blocked: that address is private, local or not allowed."
							: `Could not open the page (${nav.errorText}).`,
					);
				}
				await settle(session);
				return snapshot(session, context);
			}
			case "snapshot":
				return snapshot(session, context);
			case "click": {
				if (!input.ref) throw new Error("click needs a ref from the latest snapshot");
				const hit = await evalJs<{ x: number; y: number } | null>(
					session,
					`(() => { const e = document.querySelector('[data-ra-ref="${input.ref}"]'); if (!e) return null;
					  e.scrollIntoView({ block: 'center', inline: 'center' }); const r = e.getBoundingClientRect();
					  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
				);
				if (!hit) throw new Error(`No element with ref ${input.ref}. Take a new snapshot first.`);
				for (const type of ["mouseMoved", "mousePressed", "mouseReleased"] as const) {
					await session.send("Input.dispatchMouseEvent", {
						type,
						x: hit.x,
						y: hit.y,
						button: type === "mouseMoved" ? "none" : "left",
						clickCount: type === "mouseMoved" ? 0 : 1,
					});
				}
				await settle(session);
				return snapshot(session, context);
			}
			case "type": {
				if (!input.ref) throw new Error("type needs a ref from the latest snapshot");
				if (input.text === undefined) throw new Error("type needs text");
				const kind = await evalJs<string>(
					session,
					`(() => { const e = document.querySelector('[data-ra-ref="${input.ref}"]'); if (!e) return 'missing';
					  if ((e.getAttribute('type') || '').toLowerCase() === 'password') return 'password';
					  e.scrollIntoView({ block: 'center' }); e.focus();
					  if (typeof e.select === 'function') e.select(); else document.execCommand('selectAll');
					  return 'ok'; })()`,
				);
				if (kind === "missing") throw new Error(`No element with ref ${input.ref}. Take a new snapshot first.`);
				if (kind === "password") {
					throw new Error(
						"That is a password field. Do not type passwords for the user: ask them to open the browser in visible mode and type it themselves.",
					);
				}
				await session.send("Input.insertText", { text: input.text });
				if (input.submit) await pressKey(session, "Enter");
				await settle(session);
				return snapshot(session, context);
			}
			case "press": {
				await pressKey(session, input.key ?? "Enter");
				await settle(session);
				return snapshot(session, context);
			}
			case "scroll": {
				const sign = input.direction === "up" ? -1 : 1;
				await evalJs(session, `window.scrollBy(0, ${sign} * window.innerHeight * 0.8)`);
				await sleep(300);
				return snapshot(session, context);
			}
			case "back": {
				const hist = await session.send<{
					currentIndex: number;
					entries: Array<{ id: number }>;
				}>("Page.getNavigationHistory");
				const prev = hist.entries[hist.currentIndex - 1];
				if (!prev) throw new Error("There is no earlier page.");
				await session.send("Page.navigateToHistoryEntry", { entryId: prev.id });
				await settle(session);
				return snapshot(session, context);
			}
			case "screenshot": {
				const shot = await session.send<{ data: string }>("Page.captureScreenshot", {
					format: "png",
				});
				const dir = options.screenshotDir ?? join(tmpdir(), "rogue-browser");
				mkdirSync(dir, { recursive: true });
				const file = join(dir, `shot-${Date.now()}.png`);
				writeFileSync(file, Buffer.from(shot.data, "base64"));
				return `Screenshot saved to ${file}. Open it with read_files to look at it.`;
			}
			default:
				throw new Error(`Unknown browser action: ${String((input as BrowserInput).action)}`);
		}
	}

	async function pressKey(session: CdpSession, name: string): Promise<void> {
		const k = KEYS[name];
		if (!k) throw new Error(`Unsupported key "${name}". Use one of: ${Object.keys(KEYS).join(", ")}.`);
		await session.send("Input.dispatchKeyEvent", {
			type: "keyDown",
			key: k.key,
			code: k.code,
			windowsVirtualKeyCode: k.vk,
			...(k.text ? { text: k.text } : {}),
		});
		await session.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			key: k.key,
			code: k.code,
			windowsVirtualKeyCode: k.vk,
		});
	}

	return (input, context) => {
		// One browser, one command at a time.
		const next = queue.then(() => run(input, context));
		queue = next.catch(() => {});
		return next;
	};
}
