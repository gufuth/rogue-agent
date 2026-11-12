"use client";

import {
	ArrowLeft,
	ChevronDown,
	Copy,
	Eye,
	EyeOff,
	Plus,
	Trash2,
} from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { PageFrame, PageHeader } from "../page-layout";
import { ModelIdInput } from "./model-id-input";

const CAPABILITY_OPTIONS = [
	"streaming",
	"tools",
	"reasoning",
	"vision",
	"prompt-cache",
] as const;

type Capability = (typeof CAPABILITY_OPTIONS)[number];

export interface AddProviderPayload {
	providerId: string;
	name: string;
	baseUrl: string;
	apiKey?: string;
	headers?: Record<string, string>;
	timeoutMs?: number;
	models: string[];
	defaultModelId?: string;
	modelsSourceUrl?: string;
	capabilities?: Capability[];
}

interface NewProviderForm {
	providerId: string;
	name: string;
	models: string[];
	defaultModel: string;
	apiKey: string;
	baseUrl: string;
	modelsSourceUrl: string;
	/** Wave 10: rows carry their own id, so typing a name never re-keys the row. */
	headers: HeaderRow[];
	timeoutMs: string;
	capabilities: Capability[];
}

interface HeaderRow {
	id: number;
	name: string;
	value: string;
}

export function AddProviderContent({
	variant = "page",
	onBack,
	onSave,
	existingProviderIds,
}: {
	/** "dialog" renders only the form body for use inside a Dialog. */
	variant?: "page" | "dialog";
	onBack: () => void;
	onSave: (payload: AddProviderPayload) => Promise<void>;
	existingProviderIds: string[];
}) {
	const [form, setForm] = useState<NewProviderForm>({
		providerId: "",
		name: "",
		models: [],
		defaultModel: "",
		apiKey: "",
		baseUrl: "",
		modelsSourceUrl: "",
		headers: [],
		timeoutMs: "",
		capabilities: ["streaming", "tools"],
	});
	const nextHeaderId = useRef(1);
	const uid = useId();
	const fieldId = (name: string) => `${uid}-${name}`;
	const [showApiKey, setShowApiKey] = useState(false);
	const [showAdvanced, setShowAdvanced] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const normalizedProviderId = useMemo(
		() => form.providerId.trim().toLowerCase().replace(/\s+/g, "-"),
		[form.providerId],
	);

	const duplicateProviderId =
		existingProviderIds.includes(normalizedProviderId);
	const duplicateHeaderName = useMemo(() => {
		const seen = new Set<string>();
		for (const row of form.headers) {
			const name = row.name.trim().toLowerCase();
			if (!name) continue;
			if (seen.has(name)) return true;
			seen.add(name);
		}
		return false;
	}, [form.headers]);
	const hasManualModels = form.models.length > 0;
	const hasModelsSource = form.modelsSourceUrl.trim().length > 0;
	const canSave =
		normalizedProviderId.length > 0 &&
		form.name.trim().length > 0 &&
		form.baseUrl.trim().length > 0 &&
		(hasManualModels || hasModelsSource) &&
		!duplicateProviderId &&
		!duplicateHeaderName;

	const updateModels = (nextModels: string[]) => {
		setForm((prev) => {
			return {
				...prev,
				models: nextModels,
				defaultModel: !nextModels.includes(prev.defaultModel)
					? (nextModels[0] ?? "")
					: prev.defaultModel || nextModels[0] || "",
			};
		});
	};

	const toggleCapability = (cap: Capability) => {
		setForm((prev) => ({
			...prev,
			capabilities: prev.capabilities.includes(cap)
				? prev.capabilities.filter((c) => c !== cap)
				: [...prev.capabilities, cap],
		}));
	};

	const addHeader = () => {
		const id = nextHeaderId.current++;
		setForm((prev) => ({
			...prev,
			headers: [...prev.headers, { id, name: "", value: "" }],
		}));
	};

	const updateHeader = (id: number, patch: Partial<Omit<HeaderRow, "id">>) => {
		setForm((prev) => ({
			...prev,
			headers: prev.headers.map((row) =>
				row.id === id ? { ...row, ...patch } : row,
			),
		}));
	};

	const removeHeader = (id: number) => {
		setForm((prev) => ({
			...prev,
			headers: prev.headers.filter((row) => row.id !== id),
		}));
	};

	const handleSave = async () => {
		if (!canSave || saving) {
			return;
		}
		setSaving(true);
		setError(null);
		try {
			await onSave({
				providerId: normalizedProviderId,
				name: form.name.trim(),
				baseUrl: form.baseUrl.trim(),
				apiKey: form.apiKey.trim() || undefined,
				headers: Object.fromEntries(
					form.headers
						.map((row) => [row.name.trim(), row.value] as const)
						.filter(([name]) => name.length > 0),
				),
				timeoutMs:
					form.timeoutMs.trim().length > 0
						? Number.parseInt(form.timeoutMs.trim(), 10)
						: undefined,
				models: form.models,
				defaultModelId: form.defaultModel || form.models[0],
				modelsSourceUrl: form.modelsSourceUrl.trim() || undefined,
				capabilities:
					form.capabilities.length > 0 ? form.capabilities : undefined,
			});
		} catch (saveError) {
			setError(
				saveError instanceof Error ? saveError.message : String(saveError),
			);
		} finally {
			setSaving(false);
		}
	};

	const content = (
		<div className="flex flex-col gap-6">
			<div className="rounded-lg border border-border p-5">
				<h3 className="mb-4 text-sm font-semibold text-foreground">
					OpenAI-Compatible Provider
				</h3>
				<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
					<div>
						<Label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor={fieldId("id")}>
							Provider ID
						</Label>
						<input
							type="text"
							value={form.providerId}
							onChange={(e) =>
								setForm((prev) => ({ ...prev, providerId: e.target.value }))
							}
							id={fieldId("id")}
				aria-describedby={`${fieldId("id-help")}${duplicateProviderId ? ` ${fieldId("id-error")}` : ""}`}
				aria-invalid={duplicateProviderId || undefined}
				placeholder="my-provider"
							className="w-full rounded-lg border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
						/>
						<p className="mt-1.5 text-xs text-muted-foreground" id={fieldId("id-help")}>
								Lowercase ID used in provider registry.
						</p>
						{duplicateProviderId ? (
							<p className="mt-1 text-xs text-destructive" id={fieldId("id-error")} role="alert">
									This provider ID already exists.
							</p>
						) : null}
					</div>
					<div>
						<Label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor={fieldId("name")}>
							Provider Name
						</Label>
						<input
							type="text"
							value={form.name}
							onChange={(e) =>
								setForm((prev) => ({ ...prev, name: e.target.value }))
							}
							id={fieldId("name")} placeholder="My Provider"
							className="w-full rounded-lg border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
						/>
					</div>
				</div>
			</div>

			<div className="rounded-lg border border-border p-5">
				<Label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor={fieldId("base-url")}>
					Base URL
				</Label>
				<input
					type="url"
					value={form.baseUrl}
					onChange={(e) =>
						setForm((prev) => ({ ...prev, baseUrl: e.target.value }))
					}
					id={fieldId("base-url")} placeholder="https://api.example.com/v1"
					className="w-full rounded-lg border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
				/>
			</div>

			<div className="rounded-lg border border-border p-5">
				<Label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor={fieldId("models-url")}>
					Model Source URL (Optional)
				</Label>
				<input
					type="url"
					value={form.modelsSourceUrl}
					onChange={(e) =>
						setForm((prev) => ({
							...prev,
							modelsSourceUrl: e.target.value,
						}))
					}
					id={fieldId("models-url")} placeholder="https://api.example.com/v1/models"
					className="w-full rounded-lg border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
				/>
				<p className="mt-1.5 text-xs text-muted-foreground">
					Supported JSON: OpenAI `/models` shape with a `data` array, or a
					direct model array.
				</p>
			</div>

			<div className="rounded-lg border border-border p-5">
				<Label className="mb-2 block text-xs font-medium text-muted-foreground">
					Models
				</Label>
				<ModelIdInput ariaLabel="Model IDs" models={form.models} onChange={updateModels} />
				<p className="mt-1.5 text-xs text-muted-foreground">
					Add at least one model or set a Model Source URL.
				</p>
			</div>

			{form.models.length > 1 ? (
				<div className="rounded-lg border border-border p-5">
					<Label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor={fieldId("default-model")}>
						Default Model
					</Label>
					<select id={fieldId("default-model")} value={form.defaultModel}
						onChange={(e) =>
							setForm((prev) => ({ ...prev, defaultModel: e.target.value }))
						}
						className="w-full rounded-lg border border-border bg-input px-3 py-2 text-sm text-foreground outline-none focus:ring-1 focus:ring-ring"
					>
						{form.models.map((model) => (
							<option key={model} value={model}>
								{model}
							</option>
						))}
					</select>
				</div>
			) : null}

			<div className="rounded-lg border border-border p-5">
				<Label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor={fieldId("api-key")}>
					API Key (Optional)
				</Label>
				<div className="relative">
					<input
						type={showApiKey ? "text" : "password"}
						value={form.apiKey}
						onChange={(e) =>
							setForm((prev) => ({ ...prev, apiKey: e.target.value }))
						}
						id={fieldId("api-key")} placeholder="sk-..."
						className="w-full rounded-lg border border-border bg-input px-3 py-2 pr-20 font-mono text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
					/>
					<div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
						<Button
							onClick={() => setShowApiKey(!showApiKey)}
							variant="ghost"
							className="rounded-md p-1 transition-colors"
							aria-label={showApiKey ? "Hide API key" : "Show API key"}
						>
							{showApiKey ? (
								<EyeOff className="h-4 w-4" />
							) : (
								<Eye className="h-4 w-4" />
							)}
						</Button>
						<Button
							onClick={() => navigator.clipboard.writeText(form.apiKey)}
							variant="ghost"
							className="rounded-md p-1 transition-colors"
							aria-label="Copy API key"
						>
							<Copy className="h-4 w-4" />
						</Button>
					</div>
				</div>
			</div>

			<div className="rounded-lg border border-border p-5">
				<Label className="mb-3 block text-xs font-medium text-muted-foreground">
					Capabilities
				</Label>
				<div className="flex flex-wrap gap-2">
					{CAPABILITY_OPTIONS.map((cap) => (
						<Button
							aria-pressed={form.capabilities.includes(cap)}
								key={cap}
								onClick={() => toggleCapability(cap)}
							className={cn(
								"rounded-lg border px-3 py-1.5 text-xs font-medium transition-all",
								form.capabilities.includes(cap)
									? "border-primary/40 bg-primary/10 text-primary"
									: "border-border bg-card text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground",
							)}
						>
							{cap.replace(/-/g, " ")}
						</Button>
					))}
				</div>
			</div>

			<div className="rounded-lg border border-border overflow-hidden">
				<Button
					aria-expanded={showAdvanced}
						onClick={() => setShowAdvanced(!showAdvanced)}
					className="flex w-full items-center justify-between px-5 py-4 text-sm font-medium transition-colors text-foreground/40"
					variant="ghost"
				>
					Advanced Settings
					<ChevronDown
						className={cn(
							"h-4 w-4 text-muted-foreground transition-transform",
							showAdvanced && "rotate-180",
						)}
					/>
				</Button>

				{showAdvanced ? (
					<div className="border-t border-border px-5 py-5 flex flex-col gap-5">
						<div>
							<Label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor={fieldId("timeout")}>
								Timeout (ms)
							</Label>
							<input
								type="number"
								value={form.timeoutMs}
								onChange={(e) =>
									setForm((prev) => ({
										...prev,
										timeoutMs: e.target.value,
									}))
								}
								id={fieldId("timeout")} placeholder="30000"
								className="w-full rounded-lg border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
							/>
						</div>

						<div>
							<Label className="mb-2 block text-xs font-medium text-muted-foreground">
								Custom Headers
							</Label>
							<div className="flex flex-col gap-2">
								{form.headers.map((row) => (
									<div key={row.id} className="flex items-center gap-2">
										<input
											type="text"
											value={row.name}
											onChange={(e) =>
												updateHeader(row.id, { name: e.target.value })
											}
											aria-label={`Header ${form.headers.indexOf(row) + 1} name`} placeholder="Header name"
											className="flex-1 rounded-lg border border-border bg-input px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
										/>
										<input
											type="text"
											value={row.value}
											onChange={(e) =>
												updateHeader(row.id, { value: e.target.value })
											}
											aria-label={`Header ${form.headers.indexOf(row) + 1} value`} placeholder="Value"
											className="flex-1 rounded-lg border border-border bg-input px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-1 focus:ring-ring"
										/>
										<Button
											onClick={() => removeHeader(row.id)}
											className="rounded-md p-2 text-muted-foreground hover:text-destructive transition-colors"
											aria-label="Remove header"
										>
											<Trash2 className="h-4 w-4" />
										</Button>
									</div>
								))}
								<Button
									onClick={addHeader}
									className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium hover:text-foreground transition-colors w-fit"
								>
									<Plus className="h-3 w-3" />
									Add Header
								</Button>
								{duplicateHeaderName ? (
									<p className="text-xs text-destructive">
										Header names must be different.
									</p>
								) : null}
							</div>
						</div>
					</div>
				) : null}
			</div>

			{error ? <p className="text-sm text-destructive">{error}</p> : null}

			<div className="flex items-center justify-end gap-3 pt-2">
				<Button
					onClick={onBack}
					className="rounded-lg border border-border px-4 py-2 text-sm font-medium hover:bg-surface-hover hover:text-foreground"
				>
					Cancel
				</Button>
				<Button
					onClick={() => void handleSave()}
					disabled={!canSave || saving}
					className={cn(
						"rounded-lg px-4 py-2 text-sm font-medium",
						canSave && !saving
							? "bg-primary hover:bg-primary/90"
							: "bg-muted cursor-not-allowed text-foreground",
					)}
				>
					{saving ? "Saving..." : "Add Provider"}
				</Button>
			</div>
		</div>
	);

	if (variant === "dialog") {
		return content;
	}

	return (
		<PageFrame contentClassName="max-w-4xl">
			<PageHeader
				description="Add an OpenAI-compatible provider and choose its available models."
				title="Add Provider"
				actions={
					<Button
						onClick={onBack}
						variant="secondary"
						className="rounded-md p-1.5"
						aria-label="Back to providers"
					>
						<ArrowLeft className="size-4" />
						Providers
					</Button>
				}
			/>
			{content}
		</PageFrame>
	);
}
