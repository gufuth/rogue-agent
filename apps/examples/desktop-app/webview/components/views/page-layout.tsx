import type { ComponentType, ReactNode } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";

type PageFrameProps = {
	children: ReactNode;
	className?: string;
	contentClassName?: string;
};

export function PageFrame({
	children,
	className,
	contentClassName,
}: PageFrameProps) {
	return (
		<ScrollArea className="h-full">
			<div
				className={cn(
					// --page-px / --page-pt let PageHeader bleed its command strip to the
					// frame edge and stay pinned while the page scrolls.
					"px-(--page-px) py-(--page-pt) [--page-px:calc(var(--spacing)*18)] [--page-pt:calc(var(--spacing)*10)] max-[1200px]:[--page-px:calc(var(--spacing)*8)] max-[720px]:[--page-px:calc(var(--spacing)*4)] max-[720px]:[--page-pt:calc(var(--spacing)*5)]",
					className,
				)}
			>
				<div className={cn("max-w-344", contentClassName)}>{children}</div>
			</div>
		</ScrollArea>
	);
}

type PageHeaderProps = {
	actions?: ReactNode;
	className?: string;
	description?: ReactNode;
	icon?: ComponentType<{ className?: string }>;
	meta?: ReactNode;
	title: ReactNode;
};

export function PageHeader({
	actions,
	className,
	description,
	icon: Icon,
	meta,
	title,
}: PageHeaderProps) {
	return (
		<>
			<section
				className={cn(
					// Fixed command strip: title left, primary actions right, pinned to the
					// top of the scrolling page with a firm bottom edge.
					"sticky top-0 z-20 mt-[calc(var(--page-pt,0px)*-1)] mx-[calc(var(--page-px,0px)*-1)] flex min-h-12 items-center justify-between gap-4 border-b border-border bg-card px-[var(--page-px,0px)] py-2 shadow-sm max-[860px]:flex-wrap",
					description ? "mb-4" : "mb-8",
					className,
				)}
				data-slot="page-command-bar"
			>
				<div className="flex min-w-0 items-center gap-2.5">
					{Icon ? <Icon className="size-5 shrink-0 text-primary" /> : null}
					<h1 className="truncate text-lg font-semibold text-foreground">
						{title}
					</h1>
					{meta}
				</div>
				{actions ? (
					<div className="flex shrink-0 flex-wrap items-center justify-end gap-2 max-[860px]:justify-start">
						{actions}
					</div>
				) : null}
			</section>
			{description ? (
				<p className="mb-8 max-w-2xl text-base text-muted-foreground">
					{description}
				</p>
			) : null}
		</>
	);
}

type PageEmptyStateProps = {
	children: ReactNode;
	className?: string;
};

export function PageEmptyState({ children, className }: PageEmptyStateProps) {
	return (
		<div
			className={cn(
				"rounded-lg border border-dashed border-border bg-card px-5 py-4 text-sm leading-6 text-muted-foreground",
				className,
			)}
		>
			{children}
		</div>
	);
}

type CommandBadgeProps = {
	children: ReactNode;
	className?: string;
};

export function CommandBadge({ children, className }: CommandBadgeProps) {
	return (
		<span
			className={cn(
				"rounded-md border border-border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground",
				className,
			)}
		>
			{children}
		</span>
	);
}
