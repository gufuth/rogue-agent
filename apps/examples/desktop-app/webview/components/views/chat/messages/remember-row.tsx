import { useState } from "react";
import type { ChatMessage } from "@/lib/chat-schema";
import { desktopClient } from "@/lib/desktop-client";
import { buildToolPresentation } from "./tool-summaries";

/**
 * Wave 22: the visible row for every memory save. "Remembered" appears only
 * after the helper reports the note was written and read back; a failure says
 * "Not saved" and why. Undo asks the helper to take that one save back.
 */
export function RememberRow({ message }: { message: ChatMessage }) {
	const { payload, inProgress, summary } = buildToolPresentation(message);
	const [undone, setUndone] = useState<"no" | "busy" | "yes" | "failed">("no");
	const [failReason, setFailReason] = useState("");
	const raw = payload?.result;
	const text =
		typeof raw === "string"
			? raw
			: typeof summary.outputText === "string"
				? summary.outputText
				: "";
	const saved = /^Remembered:/.test(text);
	const forgot = /^Forgot:/.test(text);
	const id = [...text.matchAll(/\[([^\]\s]+)\]/g)].pop()?.[1];
	// The last [token] is this change's own operation id (Undo uses it); the
	// note id before it is bookkeeping. Neither is shown to the user.
	const shown = text.replace(/\s*\[[^\]\s]+\]/g, "");

	const undo = async () => {
		if (!id) return;
		setUndone("busy");
		try {
			const r = await desktopClient.invoke<{ ok: boolean; reason?: string }>("memory_undo_item", { id });
			setFailReason(r?.ok === false ? (r.reason ?? "") : "");
			setUndone(r?.ok === false ? "failed" : "yes");
		} catch {
			setFailReason("");
			setUndone("failed");
		}
	};

	let body: string;
	if (inProgress) body = "Saving to memory…";
	else if (saved || forgot) body = shown;
	else body = text || "Not saved: no answer from memory.";

	return (
		<div
			className="flex items-center gap-2 rounded-md px-2 py-1 text-sm text-muted-foreground"
			data-testid="remember-row"
		>
			<span>{undone === "yes" ? `Undone. ${body}` : body}</span>
			{(saved || forgot) && id && undone !== "yes" ? (
				<button
					className="text-xs text-foreground underline underline-offset-2 disabled:opacity-50"
					disabled={undone === "busy"}
					onClick={() => void undo()}
					type="button"
				>
					Undo
				</button>
			) : null}
			{undone === "failed" ? (
				<span className="text-xs text-destructive" role="alert">
					{failReason ? `Not undone: ${failReason}` : "Could not undo."}
				</span>
			) : null}
		</div>
	);
}
