"use client";

import { useEffect, useState } from "react";
import { RogueMarkTile } from "@/components/rogue-mark-tile";
import { RogueStage } from "@/components/rogue-mascot/rogue-stage";
import { useMountVariant } from "@/components/rogue-mascot/use-copy-variant";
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
				Updates are manual. Rogue Agent doesn&apos;t check for new releases. To
				upgrade, run a newer installer over this one. Your settings, sessions
				and key stay where they are.
			</p>
		</div>
	);
}

/**
 * Wave 15: the support line. No email address and no service: the owner takes
 * the log folder and the exported file to Claude Code.
 */
function SupportRow() {
	return (
		<div
			className="flex flex-col gap-1 border-b py-4"
			data-testid="about-support"
		>
			<p className="text-base font-semibold text-foreground">
				If something breaks
			</p>
			<p className="text-sm text-muted-foreground">
				Logs are kept in <code>%LOCALAPPDATA%\RogueAgent\cline</code>. In
				Settings, General, Diagnostics, press Export to save a file you can
				attach. Bring the log folder and that file to Claude Code.
			</p>
		</div>
	);
}

/**
 * The identity pair from the Build 14 brand package: the Alias R is the
 * signature (Windows icon, taskbar), the operative is its character. An
 * editorial composition on the dark Agent Stage, the same in light and dark,
 * so neither black mark ever sits on a dark surface. Text on the Stage uses
 * the Stage ink, not the app's theme colors.
 */
function AboutMark() {
	return <RogueMarkTile className="size-10" />;
}

function IdentityRow() {
	return (
		<div className="border-b py-4" data-testid="about-identity">
			<RogueStage
				after={
					<div className="ra-about-stage__copy">
						<p className="ra-about-stage__tagline">
							Independent of everyone else. Accountable to you.
						</p>
						<p className="ra-about-stage__caption" data-testid="about-secondary">
							Built to work. Not to make a scene.
						</p>
					</div>
				}
				className="ra-about-stage"
				figure="hero"
				mascotSize={176}
				state="idle"
				variant="hero"
			/>
		</div>
	);
}

export function AboutContent() {
	const appVersion = useAppVersion();
	const supportCopy = useMountVariant("aboutSupport");

	return (
		<PageFrame>
			<PageHeader
				description={
					<span data-testid="about-runs-local">
						{supportCopy.title} {supportCopy.detail}
					</span>
				}
				icon={AboutMark}
				meta={
					<span className="flex items-center gap-2">
						{appVersion ? (
							<span
								className="font-mono text-base text-muted-foreground"
								data-testid="about-version"
							>
								{`Version ${appVersion}`}
							</span>
						) : null}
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
				<IdentityRow />
				<UpdateRow />
				<SupportRow />
				<div className="flex flex-col gap-1 border-b py-4">
					<p className="text-base font-semibold text-foreground">
						Built on open source
					</p>
					<p className="text-sm text-muted-foreground">
						Rogue Agent is a Windows desktop coding agent. It runs on your own
						provider key and keeps its settings and history in its own folder.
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
