"use client";

import { describeRunFailure } from "@/lib/run-error";

/**
 * A run failure in plain words, with the raw technical text behind a
 * "Details" disclosure. Text with nothing to translate renders as before.
 */
export function RunErrorText({ text }: { text: string }) {
	const { message, details } = describeRunFailure(text);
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
		</>
	);
}
