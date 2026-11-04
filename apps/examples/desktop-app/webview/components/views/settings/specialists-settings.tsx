import { useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import { newSpecialistId, specialistsStore } from "@/lib/specialists";

export function SpecialistsSettings() {
	const state = useSyncExternalStore(
		specialistsStore.subscribe,
		specialistsStore.get,
		specialistsStore.serverSnapshot,
	);
	const [name, setName] = useState("");
	const [instructions, setInstructions] = useState("");
	const add = () => {
		if (!name.trim()) return;
		specialistsStore.set({
			...state,
			specialists: [
				...state.specialists,
				{
					id: newSpecialistId(),
					name: name.trim(),
					instructions: instructions.trim(),
				},
			],
		});
		setName("");
		setInstructions("");
	};
	return (
		<section className="mb-8" data-slot="specialists-settings">
			<h2 className="mb-1 text-sm font-semibold">Specialists</h2>
			<p className="mb-3 text-xs text-muted-foreground">
				Saved instructions with a name, like Reviewer or Docs writer. The one you
				switch on is added to the rules of every new task. Ctrl+K also switches
				them.
			</p>
			{state.specialists.length === 0 ? (
				<p className="mb-3 text-xs text-muted-foreground">None saved yet.</p>
			) : (
				<ul className="mb-3 space-y-2">
					{state.specialists.map((s) => {
						const active = state.activeId === s.id;
						return (
							<li
								className="flex items-start justify-between gap-3 rounded-md border border-border p-3"
								key={s.id}
							>
								<div className="min-w-0">
									<p className="text-sm font-medium">{s.name}</p>
									<p className="line-clamp-2 text-xs text-muted-foreground">
										{s.instructions || "No instructions."}
									</p>
								</div>
								<div className="flex shrink-0 gap-2 text-xs">
									<button
										aria-pressed={active}
										className={`rounded-md border px-2 py-1 ${active ? "border-primary bg-primary/10" : "border-border hover:bg-muted/40"}`}
										onClick={() =>
											specialistsStore.set({
												...state,
												activeId: active ? null : s.id,
											})
										}
										type="button"
									>
										{active ? "On" : "Switch on"}
									</button>
									<button
										className="rounded-md border border-border px-2 py-1 hover:bg-muted/40"
										onClick={() =>
											specialistsStore.set({
												specialists: state.specialists.filter(
													(x) => x.id !== s.id,
												),
												activeId: active ? null : state.activeId,
											})
										}
										type="button"
									>
										Delete
									</button>
								</div>
							</li>
						);
					})}
				</ul>
			)}
			<div className="space-y-2">
				<Input
					aria-label="Specialist name"
					onChange={(e) => setName(e.target.value)}
					placeholder="Name, for example Reviewer"
					value={name}
				/>
				<textarea
					aria-label="Specialist instructions"
					className="min-h-20 w-full rounded-md border border-border bg-background p-2 text-sm"
					onChange={(e) => setInstructions(e.target.value)}
					placeholder="What this specialist should always do"
					value={instructions}
				/>
				<button
					className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted/40 disabled:opacity-50"
					disabled={!name.trim()}
					onClick={add}
					type="button"
				>
					Save specialist
				</button>
			</div>
		</section>
	);
}
