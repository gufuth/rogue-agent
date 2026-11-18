"use client";

import { toast } from "@/hooks/use-toast";
import { describeRunFailure } from "@/lib/run-error";

/** The text "Copy report" puts on the clipboard: plain message, then the raw details. */
export function buildErrorReport(message: string, details?: string): string {
	return ["Rogue Agent error report", message, details ? `Details:\n${details}` : ""]
		.filter(Boolean)
		.join("\n\n");
}

/**
 * A run failure in plain words, with the raw technical text behind a
 * "Details" disclosure and a "Copy report" button. Text with nothing to
 * translate renders as before.
 */
export function RunErrorText({ text }: { text: string }) {
	const { message, details } = describeRunFailure(text);
	const copyReport = () => {
		void navigator.clipboard
			?.writeText(buildErrorReport(message, details))
			.then(() => toast({ title: "Report copied" }))
			.catch(() => toast({ title: "Could not copy the report" }));
	};
	return (
		<>
			<p data-testid="run-error-message">{message}</p>
			{details ? (
				<details className="mt-1 text-xs" data-testid="run-error-details">
					<summary className="cursor-pointer select-none">Details</summary>
					<pre className="mt-1 whitespace-pre-wrap break-words font-mono">
						{details}
					</pre>
				</details>
			) : null}
			<button
				className="mt-1 text-xs underline-offset-2 hover:underline"
				data-testid="run-error-copy"
				onClick={copyReport}
				title="Copies a short report you can paste into a message."
				type="button"
			>
				Copy report
			</button>
		</>
	);
}
