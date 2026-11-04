"use client";

import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import type { PaletteAction } from "@/lib/palette-actions";

const GROUPS: PaletteAction["group"][] = ["Do", "Go to", "Settings"];

/** Ctrl+K: type to find any action or settings page, Enter to go. */
export function ActionPalette({
	open,
	onOpenChange,
	actions,
	onRun,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	actions: readonly PaletteAction[];
	onRun: (id: string) => void;
}) {
	return (
		<CommandDialog
			description="Find an action or a settings page"
			onOpenChange={onOpenChange}
			open={open}
			showCloseButton={false}
			title="Command palette"
		>
			<CommandInput placeholder="Type an action or setting…" />
			<CommandList>
				<CommandEmpty>Nothing matches.</CommandEmpty>
				{GROUPS.map((group) => {
					const items = actions.filter((a) => a.group === group);
					if (items.length === 0) return null;
					return (
						<CommandGroup heading={group} key={group}>
							{items.map((action) => (
								<CommandItem
									key={action.id}
									onSelect={() => {
										onOpenChange(false);
										onRun(action.id);
									}}
									value={`${action.label} ${action.keywords ?? ""}`}
								>
									<span className="flex-1">{action.label}</span>
									{action.hint ? (
										<span className="text-xs text-muted-foreground">
											{action.hint}
										</span>
									) : null}
								</CommandItem>
							))}
						</CommandGroup>
					);
				})}
			</CommandList>
		</CommandDialog>
	);
}
