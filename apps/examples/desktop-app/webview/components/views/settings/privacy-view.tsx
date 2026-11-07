"use client";

import { ShieldCheck } from "lucide-react";
import { PrivacyPanel } from "@/components/project-tools";
import { PageFrame, PageHeader } from "../page-layout";

/** Settings > Privacy: the same "What leaves this machine" list the project menu opens. */
export function PrivacyContent() {
	return (
		<PageFrame>
			<PageHeader
				description="Everything Rogue Agent sends off this computer, and where it goes."
				icon={ShieldCheck}
				title="What leaves this machine"
			/>
			<section className="max-w-2xl" data-testid="privacy-notes">
				<PrivacyPanel />
			</section>
		</PageFrame>
	);
}
