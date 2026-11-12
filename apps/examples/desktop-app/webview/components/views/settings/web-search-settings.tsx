import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { desktopClient } from "@/lib/desktop-client";

export type WebSearchChoice =
	| "openrouter"
	| "duckduckgo"
	| "brave-api"
	| "searxng";

/** Mirrors sdk WebSearchSettingsView. The Brave key is never part of it. */
export interface WebSearchSettingsView {
	provider: WebSearchChoice | null;
	searxngUrl: string | null;
	keySet: boolean;
	envOverrides: { provider: boolean; searxngUrl: boolean; key: boolean };
}

const CHOICES: Array<{ id: WebSearchChoice; label: string; meaning: string }> = [
	{
		id: "openrouter",
		label: "My OpenRouter key (recommended)",
		meaning:
			"Uses the OpenRouter key you already saved. Nothing new to sign up for. Costs about half a cent per search, billed to that key.",
	},
	{
		id: "duckduckgo",
		label: "Free, no key",
		meaning:
			"Searches DuckDuckGo. Nothing to sign up for, but it can be blocked at times.",
	},
	{
		id: "brave-api",
		label: "Brave API key",
		meaning:
			"Searches with Brave's search service using your own key. Reliable, but Brave now asks for a card; see brave.com/search/api.",
	},
	{
		id: "searxng",
		label: "My own SearXNG",
		meaning:
			"Searches a SearXNG server that you run or trust. Type its address below.",
	},
];

const SAVED_TEXT: Record<WebSearchChoice, string> = {
	openrouter: "Saved. The next search uses your OpenRouter key.",
	duckduckgo: "Saved. The next search uses DuckDuckGo.",
	"brave-api": "Saved. The next search uses Brave Search with your key.",
	searxng: "Saved. The next search uses your SearXNG server.",
};

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function WebSearchSettings() {
	const [view, setView] = useState<WebSearchSettingsView | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [choice, setChoice] = useState<WebSearchChoice>("openrouter");
	const [url, setUrl] = useState("");
	// Write-only: typed here, sent once, then cleared. Never read back.
	const [keyInput, setKeyInput] = useState("");
	const [saving, setSaving] = useState(false);
	const [result, setResult] = useState<{ ok: boolean; text: string } | null>(
		null,
	);

	const apply = useCallback((next: WebSearchSettingsView) => {
		setView(next);
		setChoice(next.provider ?? (next.keySet ? "brave-api" : "openrouter"));
		setUrl(next.searxngUrl ?? "");
	}, []);

	useEffect(() => {
		let cancelled = false;
		desktopClient
			.invoke<WebSearchSettingsView>("get_web_search_settings")
			.then((next) => {
				if (cancelled) return;
				if (!next || typeof next.keySet !== "boolean") {
					throw new Error("the settings came back empty");
				}
				apply(next);
			})
			.catch((error) => {
				if (!cancelled) setLoadError(errorText(error));
			});
		return () => {
			cancelled = true;
		};
	}, [apply]);

	const save = async (clearBraveKey = false) => {
		setSaving(true);
		setResult(null);
		try {
			const next = await desktopClient.invoke<WebSearchSettingsView>(
				"set_web_search_settings",
				{
					// Brave cannot stay chosen once its key is gone, so removing the key falls back to the free option.
					provider:
						clearBraveKey && choice === "brave-api" ? "duckduckgo" : choice,
					searxngUrl: url.trim() ? url.trim() : null,
					...(keyInput.trim() ? { braveApiKey: keyInput.trim() } : {}),
					...(clearBraveKey ? { clearBraveKey: true } : {}),
				},
			);
			setKeyInput("");
			apply(next);
			setResult({
				ok: true,
				text: clearBraveKey ? "The saved Brave key was removed." : SAVED_TEXT[choice],
			});
		} catch (error) {
			setResult({ ok: false, text: errorText(error) });
		} finally {
			setSaving(false);
		}
	};

	return (
		<div
			className="flex flex-col gap-3 border-b py-4"
			data-testid="web-search-settings"
		>
			<div className="flex flex-col gap-1">
				<p className="text-base font-semibold text-foreground">Web search</p>
				<p className="text-sm text-muted-foreground">
					Choose how Rogue Agent looks things up on the web. A change applies to
					the next search; you do not need to restart.
				</p>
				{loadError ? (
					<p className="text-xs text-destructive" role="alert">
						Could not load web search settings: {loadError}
					</p>
				) : null}
				{view?.envOverrides.provider ? (
					<p className="text-xs text-muted-foreground">
						A setting on this computer (ROGUE_WEB_SEARCH_PROVIDER) is choosing the
						provider, so the choice below will not take effect.
					</p>
				) : null}
			</div>

			<fieldset
				className="flex flex-col gap-1"
				disabled={saving || view === null}
			>
				<legend className="sr-only">Web search provider</legend>
				{CHOICES.map((option) => (
					<label
						className="flex min-h-8 cursor-pointer items-start gap-2.5 py-1"
						htmlFor={`web-search-${option.id}`}
						key={option.id}
					>
						<input
							checked={choice === option.id}
							className="mt-1 size-4 shrink-0 accent-primary"
							id={`web-search-${option.id}`}
							name="web-search-provider"
							onChange={() => {
								setChoice(option.id);
								setResult(null);
							}}
							type="radio"
							value={option.id}
						/>
						<span className="flex flex-col">
							<span className="text-sm font-medium text-foreground">
								{option.label}
							</span>
							<span className="text-xs text-muted-foreground">
								{option.meaning}
							</span>
						</span>
					</label>
				))}
			</fieldset>

			{choice === "brave-api" ? (
				<div className="flex flex-col gap-1.5">
					<label
						className="text-sm font-medium text-foreground"
						htmlFor="web-search-key"
					>
						Brave API key
					</label>
					<div className="flex items-center gap-2">
						<Input
							autoComplete="off"
							className="min-h-8"
							disabled={saving}
							id="web-search-key"
							onChange={(event) => setKeyInput(event.target.value)}
							placeholder={
								view?.keySet
									? "A key is saved. Paste a new one to replace it."
									: "Paste your key"
							}
							spellCheck={false}
							type="password"
							value={keyInput}
						/>
						{view?.keySet ? (
							<Button
								aria-label="Remove the saved Brave key"
								className="min-h-8 shrink-0"
								disabled={saving || view.envOverrides.key}
								onClick={() => void save(true)}
								size="sm"
								type="button"
								variant="ghost"
							>
								Remove key
							</Button>
						) : null}
					</div>
					<p className="text-xs text-muted-foreground" aria-live="polite">
						{view?.keySet ? "Key set: yes." : "Key set: no."} The key is stored
						on this computer and is never shown again.
						{view?.envOverrides.key
							? " A key from ROGUE_BRAVE_SEARCH_API_KEY is also in use and takes priority."
							: ""}
					</p>
				</div>
			) : null}

			{choice === "searxng" ? (
				<div className="flex flex-col gap-1.5">
					<label
						className="text-sm font-medium text-foreground"
						htmlFor="web-search-url"
					>
						SearXNG address
					</label>
					<Input
						autoComplete="off"
						className="min-h-8"
						disabled={saving}
						id="web-search-url"
						onChange={(event) => setUrl(event.target.value)}
						placeholder="For example http://localhost:8080"
						spellCheck={false}
						value={url}
					/>
					{view?.envOverrides.searxngUrl ? (
						<p className="text-xs text-muted-foreground">
							An address from ROGUE_SEARXNG_URL is in use and takes priority.
						</p>
					) : null}
				</div>
			) : null}

			<div className="flex items-center gap-3">
				<Button
					aria-label="Save web search settings"
					className="min-h-8 shrink-0"
					disabled={saving || view === null}
					onClick={() => void save()}
					size="sm"
					type="button"
					variant="outline"
				>
					Save
				</Button>
				<p
					className={
						result && !result.ok
							? "text-xs text-destructive"
							: "text-xs text-muted-foreground"
					}
					role={result && !result.ok ? "alert" : "status"}
				>
					{saving ? "Saving…" : (result?.text ?? "")}
				</p>
			</div>
		</div>
	);
}
