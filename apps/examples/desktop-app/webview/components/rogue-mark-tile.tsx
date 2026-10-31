import { cn } from "@/lib/utils";

/** The One Mark: blue R on a dark rounded tile. Same in light and dark. */
export function RogueMarkTile({ className }: { className?: string }) {
	return (
		// biome-ignore lint/performance/noImgElement: static export, local brand file
		<img
			alt=""
			aria-hidden="true"
			className={cn("shrink-0 rounded-[22%] ring-1 ring-white/10", className)}
			draggable={false}
			src="/rogue-agent/assets/mark/mark-tile.svg"
		/>
	);
}
