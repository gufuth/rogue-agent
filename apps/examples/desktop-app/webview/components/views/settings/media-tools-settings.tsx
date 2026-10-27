import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { desktopClient } from "@/lib/desktop-client";
import { cn } from "@/lib/utils";

/** Mirrors sidecar/media-tools.ts MediaDoctorReport. */
export interface MediaToolEntry {
	id: string;
	label: string;
	tier: number;
	found: boolean;
	path: string | null;
	version: string | null;
	note: string | null;
	installHint: string | null;
	details: Record<string, string | number | boolean | null>;
}

export interface MediaDoctorReport {
	schema: 1;
	checkedAt: string;
	toolsFolder: string | null;
	toolsFolderExists: boolean;
	tools: MediaToolEntry[];
}

const TIERS: Array<{ tier: number; title: string }> = [
	{ tier: 0, title: "Basics" },
	{ tier: 1, title: "Reading videos" },
	{ tier: 2, title: "Graphics card extras (optional)" },
];

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Short install commands get a copyable code chip; longer advice wraps as text. */
function isCommandHint(hint: string): boolean {
	return /^(winget|pip|brew|choco|scoop)\s/.test(hint) && hint.length <= 48;
}

function toolSummary(tool: MediaToolEntry): string {
	if (!tool.found) return "Not found";
	if (tool.id === "ffmpeg") {
		const captions = tool.details.libass ? "can burn in captions" : "no burned-in captions";
		const license =
			typeof tool.details.license === "string" && tool.details.license !== "unknown"
				? `${tool.details.license} build, `
				: "";
		return `${license}${captions}`;
	}
	if (tool.id === "nvidia-gpu") {
		const memory =
			typeof tool.details.vramMiB === "number"
				? `, ${Math.round(tool.details.vramMiB / 1024)} GB`
				: "";
		const name =
			typeof tool.details.name === "string" && tool.details.name
				? tool.details.name
				: (tool.version ?? "Found");
		return `${name}${memory}`;
	}
	return tool.version ?? "Found";
}

export function MediaToolsSettings() {
	const [report, setReport] = useState<MediaDoctorReport | null>(null);
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [folder, setFolder] = useState("");
	const [folderError, setFolderError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	const check = useCallback(async () => {
		setChecking(true);
		setError(null);
		try {
			const next = await desktopClient.invoke<MediaDoctorReport>("get_media_doctor");
			if (!next || !Array.isArray(next.tools)) {
				throw new Error("the check gave no result");
			}
			setReport(next);
			setFolder(next.toolsFolder ?? "");
		} catch (checkError) {
			setError(errorText(checkError));
		} finally {
			setChecking(false);
		}
	}, []);

	useEffect(() => {
		void check();
	}, [check]);

	const saveFolder = async (value: string) => {
		setSaving(true);
		setFolderError(null);
		try {
			await desktopClient.invoke("set_media_tools_folder", {
				toolsFolder: value.trim() ? value.trim() : null,
			});
			await check();
		} catch (saveError) {
			setFolderError(errorText(saveError));
		} finally {
			setSaving(false);
		}
	};

	const foundCount = report?.tools.filter((tool) => tool.found).length ?? 0;

	return (
		<div className="flex flex-col gap-4 border-b py-4" data-testid="media-tools-settings">
			<div className="flex items-start justify-between gap-5 max-[720px]:flex-col max-[720px]:items-stretch">
				<div className="flex flex-col gap-1">
					<p className="text-base font-semibold text-foreground">Media tools</p>
					<p className="text-sm text-muted-foreground">
						Rogue Agent can trim, convert, caption and read video and audio using
						tools already on this computer. It never installs them for you.
					</p>
					<p className="text-sm text-muted-foreground" aria-live="polite">
						{checking
							? "Checking this computer…"
							: report
								? `${foundCount} of ${report.tools.length} found.`
								: null}
					</p>
					{error ? (
						<p className="mt-1 text-xs text-destructive" role="alert">
							Could not check media tools: {error}
						</p>
					) : null}
				</div>
				<Button
					className="w-32 shrink-0"
					disabled={checking}
					onClick={() => void check()}
					size="sm"
					type="button"
					variant="outline"
				>
					<RefreshCw className={cn("size-3", checking && "animate-spin")} />
					Check again
				</Button>
			</div>

			{report ? (
				<div className="flex flex-col gap-3">
					{TIERS.map(({ tier, title }) => {
						const tools = report.tools.filter((tool) => tool.tier === tier);
						if (tools.length === 0) return null;
						return (
							<div className="flex flex-col gap-1.5" key={tier}>
								<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									{title}
								</p>
								<ul className="flex flex-col gap-1">
									{tools.map((tool) => (
										<li
											className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-sm"
											data-found={tool.found ? "true" : "false"}
											key={tool.id}
										>
											<span
												aria-hidden="true"
												className={cn(
													"relative top-[-1px] inline-block size-2 shrink-0 rounded-full",
													tool.found ? "bg-blue-500" : "bg-muted-foreground/35",
												)}
											/>
											<span
												className={cn(
													"w-64 shrink-0 font-medium max-[720px]:w-auto",
													tool.found ? "text-foreground" : "text-muted-foreground",
												)}
											>
												{tool.label}
											</span>
											<span
												className={cn(
													"min-w-0 truncate",
													tool.found
														? "text-blue-700 dark:text-blue-300"
														: "text-muted-foreground",
												)}
												title={tool.path ?? undefined}
											>
												{tool.found ? toolSummary(tool) : "Not found"}
											</span>
											{!tool.found && tool.installHint ? (
												isCommandHint(tool.installHint) ? (
													<code className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground select-all">
														{tool.installHint}
													</code>
												) : (
													<span className="basis-full pl-[1.125rem] text-xs text-muted-foreground">
														{tool.installHint}
													</span>
												)
											) : null}
										</li>
									))}
								</ul>
							</div>
						);
					})}
				</div>
			) : null}

			<div className="flex flex-col gap-1.5">
				<label className="text-sm font-medium text-foreground" htmlFor="media-tools-folder">
					Extra tools folder (optional)
				</label>
				<p className="text-xs text-muted-foreground">
					A folder where you keep extra tools, like DarkIR or Real-ESRGAN. Rogue Agent
					looks inside it too.
				</p>
				<div className="flex items-center gap-2">
					<Input
						id="media-tools-folder"
						onChange={(event) => setFolder(event.target.value)}
						placeholder="For example D:\Tools"
						spellCheck={false}
						value={folder}
					/>
					<Button
						className="shrink-0"
						disabled={saving || checking}
						onClick={() => void saveFolder(folder)}
						size="sm"
						type="button"
						variant="outline"
					>
						Save
					</Button>
					{report?.toolsFolder ? (
						<Button
							className="shrink-0"
							disabled={saving || checking}
							onClick={() => void saveFolder("")}
							size="sm"
							type="button"
							variant="ghost"
						>
							Clear
						</Button>
					) : null}
				</div>
				{folderError ? (
					<p className="text-xs text-destructive" role="alert">
						{folderError}
					</p>
				) : report?.toolsFolder && !report.toolsFolderExists ? (
					<p className="text-xs text-muted-foreground">That folder is missing now.</p>
				) : null}
			</div>
		</div>
	);
}
