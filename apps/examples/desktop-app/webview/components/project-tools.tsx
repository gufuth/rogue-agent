"use client";

import { useCallback, useEffect, useState } from "react";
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
import { desktopClient } from "@/lib/desktop-client";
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

function NotesPanel({ workspacePath }: { workspacePath?: string }) {
	const [notes, setNotes] = useState<Notes | null>(null);
	const [yours, setYours] = useState("");
	const [learned, setLearned] = useState("");
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		desktopClient
			.invoke<Notes>("read_project_notes", notesArgs(workspacePath))
			.then((value) => {
				setNotes(value);
				setYours(value.yours);
				setLearned(value.learned);
			})
			.catch((e) => setError(e instanceof Error ? e.message : String(e)));
	}, [workspacePath]);

	const save = useCallback(async () => {
		try {
			const saved = await desktopClient.invoke<Notes>("write_project_notes", {
				...notesArgs(workspacePath),
				yours,
				learned,
			});
			setNotes(saved);
			toast({ title: "Project notes saved", description: saved.path });
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [yours, learned, workspacePath]);

	if (error) return <p className="text-sm text-destructive">{error}</p>;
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
			<div>
				<Button onClick={() => void save()} size="sm" type="button">
					Save notes
				</Button>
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

function TrustPanel() {
	const [step, setStep] = useState<TrustStep | null>(null);
	useEffect(() => {
		desktopClient
			.invoke<{ mode: AccessMode }>("get_access_settings")
			.then((view) =>
				setStep(trustStepFor({ ask: readAskBeforeTools(), mode: view.mode })),
			)
			.catch(() => undefined);
	}, []);
	const choose = async (next: TrustStep) => {
		const wanted = settingsForTrustStep(next);
		try {
			await desktopClient.invoke("set_access_settings", { mode: wanted.mode });
			setAskBeforeTools(wanted.ask);
			window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
			setStep(next);
			toast({
				title: "Trust level changed",
				description: "New sessions use it. A session already running keeps its own.",
			});
		} catch (e) {
			toast({
				title: "Could not change the trust level",
				description: e instanceof Error ? e.message : String(e),
			});
		}
	};
	return (
		<div className="flex flex-col gap-2" role="radiogroup" aria-label="Trust level">
			{TRUST_STEPS.map((info) => (
				<button
					aria-checked={step === info.id}
					className="rounded-md border border-border px-3 py-2 text-left hover:bg-surface-hover aria-checked:border-primary aria-checked:bg-surface-hover"
					key={info.id}
					onClick={() => void choose(info.id)}
					role="radio"
					type="button"
				>
					<span className="block text-sm font-medium">{info.label}</span>
					<span className="block text-sm text-muted-foreground">{info.says}</span>
				</button>
			))}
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
	const title =
		tool === "notes" && projectLabel
			? `${PROJECT_TOOL_TITLES.notes}: ${projectLabel}`
			: tool
				? PROJECT_TOOL_TITLES[tool]
				: "";
	return (
		<Dialog onOpenChange={(open) => !open && onClose()} open={tool !== null}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle className="truncate">{title}</DialogTitle>
					<DialogDescription className="sr-only">{title}</DialogDescription>
				</DialogHeader>
				{tool === "notes" ? (
					<NotesPanel key={workspacePath ?? ""} workspacePath={workspacePath} />
				) : null}
				{tool === "recipes" ? <RecipesPanel onUse={copyRecipe} /> : null}
				{tool === "privacy" ? <PrivacyPanel /> : null}
				{tool === "trust" ? <TrustPanel /> : null}
			</DialogContent>
		</Dialog>
	);
}
