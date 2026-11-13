import { toolPlainName } from "@/lib/tool-plain-names";

/**
 * A tool's heading in Customize > Tools: the plain name first, the code name
 * small beside it and as the hover text.
 */
export function ToolTitle({ name }: { name: string }) {
	const plain = toolPlainName(name);
	const showCode = plain !== name;
	return (
		<h3
			className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground"
			title={name}
		>
			{plain}
			{showCode ? (
				<span
					className="ml-2 font-mono text-xs font-normal text-muted-foreground"
					data-testid="tool-code-name"
				>
					{name}
				</span>
			) : null}
		</h3>
	);
}
