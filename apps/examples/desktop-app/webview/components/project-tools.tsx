"use client";

import { grantLabel, listAlwaysGrants, revokeAlwaysGrant } from "@/lib/approval-grants";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ACCESS_CHANGED_EVENT } from "@/components/access-mode-badge";
import { toast } from "@/hooks/use-toast";
import { onRadioKeyDown, radioTabIndex } from "@/lib/radio-keys";
import { desktopClient } from "@/lib/desktop-client";
import { guardedStorage } from "@/lib/guarded-storage";
import { buildPrivacyNotes } from "@/lib/privacy-notes";
import {
	addRecipe,
	loadRecipes,
	type Recipe,
	removeRecipe,
} from "@/lib/recipes";
import {
	readAskBeforeTools,
	setAskBeforeTools,
} from "@/lib/tool-approval-setting";
import {
	type AccessMode,
	settingsForTrustStep,
	NEVER_NOTICE,
	NEVER_WITHOUT_YOU,
	TRUST_STEPS,
	type TrustStep,
	trustStepFor,
} from "@/lib/trust-dial";

export type ProjectTool = "notes" | "recipes" | "privacy" | "trust";

export const PROJECT_TOOL_TITLES: Record<ProjectTool, string> = {
	notes: "Project notes",
	recipes: "My recipes",
	privacy: "What leaves this machine",
	trust: "How much to trust the agent",
};

type Notes = { yours: string; learned: string; path: string; exists: boolean };

/**
 * Opened from a project row, the notes belong to that row's folder, not to
 * whichever folder the chat has open. No path means "the open folder".
 */
export function notesArgs(workspacePath?: string): { workspacePath?: string } {
	const path = workspacePath?.trim();
	return path ? { workspacePath: path } : {};
}

const NOTES_DRAFT_PREFIX = "ra.notes-draft.";
const notesDraftKey = (workspacePath?: string) =>
	`${NOTES_DRAFT_PREFIX}${workspacePath?.trim() ?? ""}`;

function readNotesDraft(
	workspacePath?: string,
): { yours: string; learned: string } | null {
	try {
		const raw = guardedStorage.getItem(notesDraftKey(workspacePath));
		const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
		if (
			parsed &&
			typeof parsed.yours === "string" &&
			typeof parsed.learned === "string"
		) {
			return { yours: parsed.yours, learned: parsed.learned };
		}
	} catch {
		// an unreadable draft is the same as none
	}
	return null;
}

/** Called when the person chose to throw their unsaved notes away. */
export function clearNotesDraft(workspacePath?: string): void {
	guardedStorage.removeItem(notesDraftKey(workspacePath));
}

function NotesPanel({
	workspacePath,
	onDirtyChange,
}: {
	workspacePath?: string;
	onDirtyChange?: (dirty: boolean) => void;
}) {
	const [notes, setNotes] = useState<Notes | null>(null);
	const [yours, setYours] = useState("");
	const [learned, setLearned] = useState("");
	// What is on disk as far as this editor knows: the last load or save.
	const [base, setBase] = useState({ yours: "", learned: "" });
	const [loadError, setLoadError] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [conflict, setConflict] = useState<{ backupPath: string } | null>(null);
	const [saving, setSaving] = useState(false);
	const [restored, setRestored] = useState(false);
	const savingRef = useRef(false);

	useEffect(() => {
		desktopClient
			.invoke<Notes>("read_project_notes", notesArgs(workspacePath))
			.then((value) => {
				setNotes(value);
				setBase({ yours: value.yours, learned: value.learned });
				// Text typed before a crash or a forced quit comes back.
				const kept = readNotesDraft(workspacePath);
				if (kept && (kept.yours !== value.yours || kept.learned !== value.learned)) {
					setYours(kept.yours);
					setLearned(kept.learned);
					setRestored(true);
				} else {
					setYours(value.yours);
					setLearned(value.learned);
				}
			})
			.catch((e) => setLoadError(e instanceof Error ? e.message : String(e)));
	}, [workspacePath]);

	const dirty = notes !== null && (yours !== base.yours || learned !== base.learned);
	useEffect(() => {
		if (!notes) return;
		if (dirty) {
			guardedStorage.setItem(
				notesDraftKey(workspacePath),
				JSON.stringify({ yours, learned }),
			);
		} else {
			clearNotesDraft(workspacePath);
			setRestored(false);
		}
	}, [dirty, notes, yours, learned, workspacePath]);
	useEffect(() => {
		onDirtyChange?.(dirty);
		return () => onDirtyChange?.(false);
	}, [dirty, onDirtyChange]);

	const save = useCallback(
		async (overwrite = false) => {
			// One save at a time: a second click while one is running does nothing.
			if (savingRef.current) return;
			savingRef.current = true;
			setSaving(true);
			setSaveError(null);
			try {
				const saved = await desktopClient.invoke<Notes & { conflict?: { backupPath: string } }>(
					"write_project_notes",
					{
						...notesArgs(workspacePath),
						yours,
						learned,
						expectedYours: base.yours,
						expectedLearned: base.learned,
						...(overwrite ? { overwrite: true } : {}),
					},
				);
				if (saved.conflict) {
					// The file changed after it was loaded. Nothing was overwritten and
					// the text stays on screen.
					setConflict(saved.conflict);
					return;
				}
				setConflict(null);
				setNotes(saved);
				setBase({ yours, learned });
				toast({ title: "Project notes saved", description: saved.path });
			} catch {
				setSaveError(
					"We could not save your notes. Your text is still here, so you can try again.",
				);
			} finally {
				savingRef.current = false;
				setSaving(false);
			}
		},
		[yours, learned, base, workspacePath],
	);

	if (loadError) return <p className="text-sm text-destructive">{loadError}</p>;
	if (!notes) return <p className="text-sm text-muted-foreground">Loading...</p>;
	return (
		<div className="flex flex-col gap-3">
			<p className="text-xs text-muted-foreground" title={notes.path}>
				Saved as AGENTS.md in the project folder. The agent reads it at the
				start of every session.
			</p>
			<label className="text-sm font-medium" htmlFor="notes-yours">
				Your notes
			</label>
			<Textarea
				className="min-h-32"
				id="notes-yours"
				onChange={(e) => setYours(e.target.value)}
				placeholder="How this project works, what to avoid, how to run the tests."
				value={yours}
			/>
			<label className="text-sm font-medium" htmlFor="notes-learned">
				Learned by the agent
			</label>
			<Textarea
				className="min-h-24"
				id="notes-learned"
				onChange={(e) => setLearned(e.target.value)}
				placeholder="Nothing learned yet. Clear this box to forget everything."
				value={learned}
			/>
			{restored && dirty ? (
				<p className="text-xs text-muted-foreground">
					We brought back notes you had typed but not saved.
				</p>
			) : null}
			{saveError ? (
				<p className="text-sm text-destructive" role="alert">
					{saveError}
				</p>
			) : null}
			{conflict ? (
				<div className="rounded-md border border-border p-3 text-sm" role="alert">
					<p>
						This file changed somewhere else after you opened it, so nothing was
						replaced. A copy of your text is saved at {conflict.backupPath}, and
						it is still here on screen.
					</p>
					<Button
						className="mt-2"
						disabled={saving}
						onClick={() => void save(true)}
						size="sm"
						type="button"
						variant="outline"
					>
						Save over it
					</Button>
				</div>
			) : null}
			<div className="flex items-center gap-3">
				<Button
					disabled={saving}
					onClick={() => void save()}
					size="sm"
					type="button"
				>
					{saving ? "Saving..." : "Save notes"}
				</Button>
				{dirty && !saving ? (
					<span className="text-xs text-muted-foreground">Not saved yet</span>
				) : null}
			</div>
		</div>
	);
}

function RecipesPanel({ onUse }: { onUse: (prompt: string) => void }) {
	const [recipes, setRecipes] = useState<Recipe[]>([]);
	const [name, setName] = useState("");
	const [prompt, setPrompt] = useState("");
	useEffect(() => setRecipes(loadRecipes()), []);
	return (
		<div className="flex flex-col gap-3">
			{recipes.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					No recipes yet. Save a prompt that worked and run it again later.
				</p>
			) : (
				<ul className="flex flex-col gap-2">
					{recipes.map((recipe) => (
						<li
							className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
							key={recipe.id}
						>
							<span className="min-w-0">
								<span className="block truncate text-sm font-medium">
									{recipe.name}
								</span>
								<span className="block truncate text-xs text-muted-foreground">
									{recipe.prompt}
								</span>
							</span>
							<span className="flex shrink-0 gap-1">
								<Button
									onClick={() => onUse(recipe.prompt)}
									size="sm"
									type="button"
									variant="outline"
								>
									Copy
								</Button>
								<Button
									onClick={() => setRecipes(removeRecipe(recipes, recipe.id))}
									size="sm"
									type="button"
									variant="text"
								>
									Delete
								</Button>
							</span>
						</li>
					))}
				</ul>
			)}
			<input
				aria-label="Recipe name"
				className="rounded-md border border-border bg-transparent px-3 py-2 text-sm"
				onChange={(e) => setName(e.target.value)}
				placeholder="Name, for example Fix the tests"
				value={name}
			/>
			<Textarea
				aria-label="Recipe prompt"
				onChange={(e) => setPrompt(e.target.value)}
				placeholder="The prompt to run again"
				value={prompt}
			/>
			<div>
				<Button
					disabled={!name.trim() || !prompt.trim()}
					onClick={() => {
						setRecipes(addRecipe(recipes, { name, prompt }));
						setName("");
						setPrompt("");
					}}
					size="sm"
					type="button"
				>
					Save recipe
				</Button>
			</div>
		</div>
	);
}

export function PrivacyPanel() {
	const [telemetryAvailable, setTelemetryAvailable] = useState(false);
	useEffect(() => {
		desktopClient
			.invoke<{ telemetryAvailable?: boolean }>("get_global_settings")
			.then((s) => setTelemetryAvailable(s?.telemetryAvailable === true))
			.catch(() => undefined);
	}, []);
	return (
		<ul className="flex flex-col gap-3">
			{buildPrivacyNotes({ telemetryAvailable }).map((note) => (
				<li key={note.title}>
					<p className="text-sm font-medium">{note.title}</p>
					<p className="text-sm text-muted-foreground">{note.text}</p>
				</li>
			))}
		</ul>
	);
}

function AlwaysAllowedList() {
	const [grants, setGrants] = useState(() => listAlwaysGrants());
	return (
		<div className="mt-1 rounded-md border border-border px-3 py-2" data-testid="always-allowed">
			<p className="text-sm font-medium">Always allowed</p>
			{grants.length === 0 ? (
				<p className="mt-1 text-sm text-muted-foreground">
					Nothing yet. When an approval card offers "Always", the step shows up here and you can take it back.
				</p>
			) : (
				<ul className="mt-1 flex flex-col gap-1">
					{grants.map((g) => (
						<li className="flex items-center justify-between gap-2 text-sm" key={g.key}>
							<span>{grantLabel(g.key)}</span>
							<button
								className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-surface-hover"
								onClick={() => {
									revokeAlwaysGrant(g.key);
									setGrants(listAlwaysGrants());
								}}
								title="Stop approving these on its own. It will ask again."
								type="button"
							>
								Take back
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function TrustPanel() {
	const [step, setStep] = useState<TrustStep | null>(null);
	const [saving, setSaving] = useState(false);
	const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
	const savingRef = useRef(false);
	const labelFor = (id: TrustStep) =>
		TRUST_STEPS.find((info) => info.id === id)?.label ?? id;
	// Reads the level the app really holds. Returns false when it could not.
	const readLevel = async (): Promise<boolean> => {
		try {
			const view = await desktopClient.invoke<{ mode: AccessMode }>(
				"get_access_settings",
			);
			setStep(trustStepFor({ ask: readAskBeforeTools(), mode: view.mode }));
			return true;
		} catch {
			return false;
		}
	};
	useEffect(() => {
		void readLevel().then((ok) => {
			if (!ok) {
				setResult({ ok: false, text: "Could not read the current trust level." });
			}
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	const [unknownLevel, setUnknownLevel] = useState(false);
	const recheck = async () => {
		setResult(null);
		if (await readLevel()) {
			setUnknownLevel(false);
		} else {
			setResult({
				ok: false,
				text: "Could not confirm the trust level. It may have changed. Check again.",
			});
		}
	};
	// One change at a time: a second click while one is saving is ignored, so
	// two writes can never land out of order.
	const choose = async (next: TrustStep) => {
		if (savingRef.current) return;
		savingRef.current = true;
		setSaving(true);
		setResult(null);
		const wanted = settingsForTrustStep(next);
		let wrote = false;
		try {
			await desktopClient.invoke("set_access_settings", { mode: wanted.mode });
			wrote = true;
			setAskBeforeTools(wanted.ask);
			window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
			// Read it back: show what the app now holds, not what we asked for.
			const view = await desktopClient.invoke<{ mode: AccessMode }>(
				"get_access_settings",
			);
			const actual = trustStepFor({ ask: readAskBeforeTools(), mode: view.mode });
			setStep(actual);
			if (actual === next) {
				setResult({ ok: true, text: `Trust level is now ${labelFor(actual)}.` });
				toast({
					title: "Trust level changed",
					description: "New sessions use it. A session already running keeps its own.",
				});
			} else {
				setResult({
					ok: false,
					text: `The app did not keep that change. It is still ${labelFor(actual)}.`,
				});
			}
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (wrote) {
				// The first write already landed. The old level on screen may be
				// wrong, so show none and read the real one again.
				setStep(null);
				setUnknownLevel(true);
				setResult({
					ok: false,
					text: `Could not confirm the trust level after the change. ${message}`,
				});
				toast({ title: "Could not confirm the trust level", description: message });
				if (await readLevel()) {
					setUnknownLevel(false);
					setResult(null);
				}
			} else {
				setResult({ ok: false, text: `Could not change the trust level. ${message}` });
				toast({ title: "Could not change the trust level", description: message });
			}
		} finally {
			savingRef.current = false;
			setSaving(false);
		}
	};
	return (
		<div className="flex flex-col gap-2" role="radiogroup" aria-label="Trust level">
			{TRUST_STEPS.map((info, index) => (
				<button
					onKeyDown={(event) =>
						onRadioKeyDown(event, index, TRUST_STEPS.length, (at) => {
							void choose(TRUST_STEPS[at].id);
						})
					}
					tabIndex={radioTabIndex(
						index,
						TRUST_STEPS.findIndex((s) => s.id === step),
					)}
					aria-checked={step === info.id}
					aria-disabled={saving}
					className="rounded-md border border-border px-3 py-2 text-left hover:bg-surface-hover aria-checked:border-primary aria-checked:bg-surface-hover aria-disabled:opacity-60"
					key={info.id}
					onClick={() => void choose(info.id)}
					role="radio"
					type="button"
				>
					<span className="block text-sm font-medium">{info.label}</span>
					<span className="block text-sm text-muted-foreground">{info.says}</span>
					<span className="block text-xs text-muted-foreground">{info.bestFor}</span>
				</button>
			))}
			{result ? (
				<p
					className={`text-sm ${result.ok ? "text-calm-done" : "text-calm-fail"}`}
					role="status"
				>
					{result.text}
				</p>
			) : null}
			{unknownLevel ? (
				<button
					className="self-start rounded-md border border-border px-3 py-1 text-sm hover:bg-surface-hover"
					onClick={() => void recheck()}
					type="button"
				>
					Check again
				</button>
			) : null}
			<div className="mt-1 rounded-md border border-border px-3 py-2" data-testid="never-without-you">
				<p className="text-sm font-medium">Never without you</p>
				<ul className="mt-1 flex flex-col gap-0.5 text-sm text-muted-foreground">
					{NEVER_WITHOUT_YOU.map((item) => (
						<li key={item.text}>
							<span aria-hidden="true" className="mr-2 inline-block w-4">
								{item.checked ? "✓" : ""}
							</span>
							{item.text}
							<span className="sr-only">
								{item.checked ? ". The program stops and asks." : ". The agent is told to ask."}
							</span>
						</li>
					))}
				</ul>
				<p className="mt-1 text-xs text-muted-foreground">{NEVER_NOTICE}</p>
			</div>
			<AlwaysAllowedList />
		</div>
	);
}

export function ProjectTools({
	tool,
	onClose,
	workspacePath,
	projectLabel,
}: {
	tool: ProjectTool | null;
	onClose: () => void;
	/** The project folder the tool was opened for (Notes only). */
	workspacePath?: string;
	/** Folder name shown in the Notes title. */
	projectLabel?: string;
}) {
	const copyRecipe = (prompt: string) => {
		void navigator.clipboard
			?.writeText(prompt)
			.then(() =>
				toast({ title: "Recipe copied", description: "Paste it into the message box." }),
			);
	};
	const [notesDirty, setNotesDirty] = useState(false);
	const [confirmClose, setConfirmClose] = useState(false);
	const askBeforeClosing = tool === "notes" && notesDirty;
	const requestClose = () => {
		if (askBeforeClosing) {
			setConfirmClose(true);
			return;
		}
		onClose();
	};
	const title =
		tool === "notes" && projectLabel
			? `${PROJECT_TOOL_TITLES.notes}: ${projectLabel}`
			: tool
				? PROJECT_TOOL_TITLES[tool]
				: "";
	return (
		<Dialog onOpenChange={(open) => !open && requestClose()} open={tool !== null}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle className="truncate">{title}</DialogTitle>
					<DialogDescription className="sr-only">{title}</DialogDescription>
				</DialogHeader>
				{tool === "notes" ? (
					<NotesPanel
						key={workspacePath ?? ""}
						onDirtyChange={setNotesDirty}
						workspacePath={workspacePath}
					/>
				) : null}
				{confirmClose && askBeforeClosing ? (
					<div className="rounded-md border border-border p-3 text-sm" role="alert">
						<p>Your notes are not saved. If you close now, you will lose them.</p>
						<div className="mt-2 flex gap-2">
							<Button
								onClick={() => setConfirmClose(false)}
								size="sm"
								type="button"
							>
								Keep editing
							</Button>
							<Button
								onClick={() => {
									setConfirmClose(false);
									setNotesDirty(false);
									clearNotesDraft(workspacePath);
									onClose();
								}}
								size="sm"
								type="button"
								variant="outline"
							>
								Discard and close
							</Button>
						</div>
					</div>
				) : null}
				{tool === "recipes" ? <RecipesPanel onUse={copyRecipe} /> : null}
				{tool === "privacy" ? <PrivacyPanel /> : null}
				{tool === "trust" ? <TrustPanel /> : null}
			</DialogContent>
		</Dialog>
	);
}
