"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { isBetaVersion, productNameForVersion } from "@/lib/app-channel";
import { formatBuildLabel } from "@/lib/build-info";
import { desktopClient } from "@/lib/desktop-client";
import { PageFrame, PageHeader } from "../page-layout";

function useAppVersion(): string | null {
	const [appVersion, setAppVersion] = useState<string | null>(null);
	useEffect(() => {
		let cancelled = false;
		void desktopClient
			.invoke<{ appVersion?: unknown }>("get_process_context")
			.then((context) => {
				if (cancelled) return;
				const version =
					typeof context?.appVersion === "string"
						? context.appVersion.trim()
						: "";
				setAppVersion(version || null);
			})
			.catch(() => {
				// Stay versionless if the sidecar is unreachable.
			});
		return () => {
			cancelled = true;
		};
	}, []);
	return appVersion;
}

/**
 * Rogue Agent has no update service: the updater has no endpoint configured
 * (src-tauri/tauri.conf.json) and nothing is downloaded or installed on its
 * own. Say so, and say how to upgrade.
 */
function UpdateRow() {
	return (
		<div
			className="flex flex-col gap-1 border-b py-4"
			data-testid="about-updates"
		>
			<p className="text-base font-semibold text-foreground">Updates</p>
			<p className="text-sm text-muted-foreground">
				Rogue Agent does not update itself and never checks for updates. To
				upgrade, run a newer installer over this one. Your settings, sessions
				and key stay where they are.
			</p>
		</div>
	);
}

export function AboutContent() {
	const appVersion = useAppVersion();

	return (
		<PageFrame>
			<PageHeader
				meta={
					<span className="flex items-center gap-2">
						<span
							className="font-mono text-base text-muted-foreground"
							data-testid="about-build"
						>
							{formatBuildLabel()}
						</span>
						{isBetaVersion(appVersion) ? (
							<Badge className="uppercase tracking-wide" variant="secondary">
								Beta
							</Badge>
						) : null}
					</span>
				}
				title={productNameForVersion(appVersion)}
			/>
			<section className="max-w-344">
				<UpdateRow />
				<div className="flex flex-col gap-1 border-b py-4">
					<p className="text-base font-semibold text-foreground">
						Built on open source
					</p>
					<p className="text-sm text-muted-foreground">
						Rogue Agent is a Windows desktop coding agent. It runs on your
						own OpenRouter key and keeps its settings and history in its own
						folder.
					</p>
				</div>
				<div className="flex flex-col gap-1 py-4" data-testid="about-licenses">
					<p className="text-base font-semibold text-foreground">Licenses</p>
					<p className="text-sm text-muted-foreground">
						Based on the Apache-2.0 licensed Cline project, with thanks to its
						authors.
					</p>
				</div>
			</section>
		</PageFrame>
	);
}
