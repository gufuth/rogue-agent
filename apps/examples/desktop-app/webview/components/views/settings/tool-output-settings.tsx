import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { desktopClient } from "@/lib/desktop-client";

interface ToolOutputView {
	limit: number;
	defaultLimit: number;
	min: number;
	max: number;
	envOverride: boolean;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ToolOutputSettings() {
	const [view, setView] = useState<ToolOutputView | null>(null);
	const [draft, setDraft] = useState("");
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		desktopClient
			.invoke<ToolOutputView>("get_tool_output_settings")
			.then((v) => {
				setView(v);
				setDraft(String(v.limit));
			})
			.catch((e) => setError(errorText(e)));
	}, []);

	const save = async (limit: number | null) => {
		setError(null);
		try {
			const next = await desktopClient.invoke<ToolOutputView>(
				"set_tool_output_settings",
				{ limit },
			);
			setView(next);
			setDraft(String(next.limit));
		} catch (e) {
			setError(errorText(e));
		}
	};

	return (
		<div
			className="flex py-4 items-center justify-between gap-5 border-b max-[720px]:flex-col max-[720px]:items-stretch"
			data-testid="tool-output-settings"
		>
			<div className="flex flex-col gap-1">
				<p className="text-base font-semibold text-foreground">Tool output limit</p>
				<p className="text-sm text-muted-foreground">
					How many characters of one command, search or file result the model
					sees. Longer results are cut in the middle. Higher costs more on every
					later request. Allowed {view?.min ?? 2000} to {view?.max ?? 48000}.
				</p>
				{view?.envOverride ? (
					<p className="text-xs text-muted-foreground">
						A setting on this computer is choosing this, so a change here will not
						take effect.
					</p>
				) : null}
				{error ? (
					<p className="text-xs text-destructive" role="alert">
						{error}
					</p>
				) : null}
			</div>
			<div className="flex items-center gap-2">
				<Input
					aria-label="Tool output limit in characters"
					className="w-24"
					inputMode="numeric"
					onBlur={() => {
						const n = Number(draft);
						if (view && Number.isFinite(n) && n !== view.limit) void save(n);
					}}
					onChange={(e) => setDraft(e.target.value)}
					value={draft}
				/>
				<button
					className="text-xs underline"
					onClick={() => void save(null)}
					type="button"
				>
					Reset
				</button>
			</div>
		</div>
	);
}
