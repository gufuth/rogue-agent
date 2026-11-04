import { useEffect, useState } from "react";
import { desktopClient } from "@/lib/desktop-client";
import { formatUsdPrecise } from "@/lib/routing/format-cost";

type Row = { name: string; usd: number };
interface Breakdown {
	totalUsd: number;
	byProject: Row[];
	byModel: Row[];
	byTool: Row[];
	sessionsRead: number;
}

const TOP = 6;

function List({ title, rows }: { title: string; rows: Row[] }) {
	return (
		<div className="min-w-0">
			<h3 className="mb-1 text-xs font-semibold text-muted-foreground">{title}</h3>
			{rows.length === 0 ? (
				<p className="text-xs text-muted-foreground">Nothing yet.</p>
			) : (
				<ul className="space-y-0.5 text-sm">
					{rows.slice(0, TOP).map((row) => (
						<li className="flex justify-between gap-3" key={row.name}>
							<span className="truncate">{row.name}</span>
							<span className="shrink-0 tabular-nums">{formatUsdPrecise(row.usd)}</span>
						</li>
					))}
					{rows.length > TOP ? (
						<li className="text-xs text-muted-foreground">
							and {rows.length - TOP} more
						</li>
					) : null}
				</ul>
			)}
		</div>
	);
}

/** Where the money went: by project, model and tool, from your saved sessions. */
export function SpendBreakdown() {
	const [data, setData] = useState<Breakdown | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		desktopClient
			.invoke<Breakdown>("get_spend_breakdown")
			.then(setData)
			.catch((e) => setError(e instanceof Error ? e.message : String(e)));
	}, []);
	return (
		<section className="mb-8" data-slot="spend-breakdown">
			<h2 className="mb-1 text-sm font-semibold">Where the money went</h2>
			<p className="mb-3 text-xs text-muted-foreground">
				From your saved sessions. A reply that called several tools is split
				evenly between them.
			</p>
			{error ? <p className="text-xs text-red-400">{error}</p> : null}
			{data ? (
				<>
					<p className="mb-3 text-sm">
						{formatUsdPrecise(data.totalUsd)} across {data.sessionsRead} sessions
					</p>
					<div className="grid gap-6 sm:grid-cols-3">
						<List rows={data.byProject} title="By project" />
						<List rows={data.byModel} title="By model" />
						<List rows={data.byTool} title="By tool" />
					</div>
				</>
			) : error ? null : (
				<p className="text-xs text-muted-foreground">Reading your sessions…</p>
			)}
		</section>
	);
}
