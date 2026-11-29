# Rogue Agent (v1.2.3) — Full Audit, Local LLM Architecture & UI Overhaul Plan

**Target Repository:** `C:\Users\ianrl\Code\independent-agent\upstream` (base branch `rogue/no-anthropic`, synced to `rogue` remote)  
**Target Desktop App:** `upstream/apps/examples/desktop-app` (`src-tauri/`, `sidecar/`, `webview/`) + workspace SDK (`sdk/packages/{llms,core,agents,shared}`)  
**Target Hardware Baseline (Aurora R16):** Windows 11 Pro (native, no WSL2), RTX 4070 SUPER (12 GB physical VRAM; ~9.8–10.8 GB usable, no iGPU on i7-14700KF), Intel Core i7-14700KF (8 P-cores / 12 E-cores), 64 GB DDR5-5200, `G:` PCIe 4.0 NVMe (`G:\AI\Models`).  
**Isolation Guardrails:** Outer repo `main` stays untouched; `_archive` and live `%LOCALAPPDATA%\RogueAgent\*` data are never touched; all Phase 2+ work lands on a new feature branch off `rogue/no-anthropic`.

---

## Pillar A: Core Architecture & Efficiency Audit

### A.1 Bottlenecks, Dead Code, Redundant Calls, Leaks & Brittle Error/Retry Paths

#### 1. Rust Shell (`src-tauri/`)
| Area | Location | Finding | Planned Fix |
|---|---|---|---|
| **Dead updater subsystem** | `src-tauri/src/main.rs:L194, L228-256, L309-311, L313, L381, L1647-1686, L1712-1725` | `updates_enabled()` hard-returns `false`, stranding the updater loop, menu handler, and 3 exposed Tauri commands (`get_update_status`, `restart_to_apply_update`, `check_for_update_now`). `hide_main_window` (`L1917-1930`) is also `#[allow(dead_code)]` with zero callers. | Gate unused updater loop/helpers cleanly behind a `#[cfg(feature = "self-updater")]` (off by default) or remove dead `hide_main_window`, keeping command stubs minimal only where webview still calls them. |
| **Windows shutdown orphan leak** | `src-tauri/src/main.rs:L413-483, L579, L601-640, L732-785` | `stop_keeping` snapshots processes via PowerShell `Get-CimInstance Win32_Process` with a 10s timeout. If PowerShell times out or fails, `born` is empty, `still_same_process` rejects every PID, and zero descendants are killed. On timeout, `run_capture_with_timeout` (`L579`) leaks a detached reader thread. | Replace PowerShell WMI spawn with a fast direct `CreateToolhelp32Snapshot` / `GetProcessTimes` helper (or fallback `rogue-killtree.exe` tree kill when snapshot fails), eliminating PowerShell cold-start latency (~400–1200ms) and timeout orphan leaks. |
| **Dev-mode workspace path bug** | `src-tauri/src/main.rs:L1089-1164, L1212-1218` | `resolve_workspace_root` runs `git rev-parse --show-toplevel` and joins `apps/examples/desktop-app/...` (breaks if invoked from outer repo root without `upstream/`), and dev `bun run sidecar/index.ts` omits `CLINE_DESKTOP_WORKSPACE_ROOT` / `CLINE_REMOTE_HELPER_DIRECTORY`. | Check both `<root>/apps/examples/desktop-app` and `<root>/upstream/apps/examples/desktop-app`, and pass consistent env vars in dev mode. |
| **Unbounded health loop & notification threads** | `src-tauri/src/main.rs:L2027-2048, L2449-2457` | Health loop polls every 5s forever and spams `app.log` on permanent spawn errors. Every `show_session_notification` spawns a new blocking OS thread (`wait_for_response`). | Add exponential backoff (`5s -> 15s -> 60s`, reset on ready) to sidecar watchdog; cap active notification listener threads (bounded semaphore/counter) so repeated notifications cannot accumulate threads. |
| **Unsynchronized log rotation & path drift** | `src-tauri/src/app_log.rs:L19-38, L71-86` | `append_capped` checks size + renames `app.log` without a mutex across threads; `log_path()` omits the `(HOME\|USERPROFILE)\.independent-agent` fallback used in `isolate_app_data()`. | Wrap `append_capped` in a `static LOG_LOCK: Mutex<()>` and share one path resolver with `isolate_app_data()`. |

#### 2. Sidecar (`sidecar/`) & Core SDK (`sdk/packages/{llms,core,agents,shared}`)
| Area | Location | Finding | Planned Fix |
|---|---|---|---|
| **Type errors masked at build time** | `webview/next.config.mjs` | `typescript.ignoreBuildErrors: true` lets production webview builds succeed with TypeScript errors unless `bun run typecheck` is manually invoked. | Enforce `bun run typecheck` in build pipeline (`prebuild`) and remove `ignoreBuildErrors: true` once verified clean. |
| **Cloud-tuned retries & timeouts hurt local servers** | `sdk/packages/llms/src/providers/ai-sdk.ts:L1171-1172, L2624-2691`; `providers/http.ts:L48`; `webview/lib/desktop-client.ts` | `MODEL_REQUEST_MAX_RETRIES = 5` and `MODEL_STREAM_MAX_RETRIES = 3` (1s–15s backoff) burn 20–30s retrying `ECONNREFUSED` when LM Studio or Strata is offline. Conversely, `fetchJson` 30s timeout and `120s` RPC timeout can prematurely abort a Tier 3 (125B MoE) cold load or 32K prompt prefill. | Fail fast (`0` retries) on loopback `ECONNREFUSED`/`ENOTFOUND`. Split connect timeout (`5s` loopback) from TTFT/stream idle timeout (`180s` for local Tier 1/3 cold load + 32K prefill). |
| **Dead telemetry / import plumbing** | `sidecar/commands.ts:L2726-2732`, `sidecar/feature-flags.ts`, `sidecar/server.ts:L268-334`, `desktop-app/package.json` | Dead `import_sessions__upstream_disabled` handler; `posthog-node` dependency and `PostHogFeatureFlagsProvider` remain wired even though `ROGUE_AGENT_TELEMETRY` is hard-off and `cloud-guard.ts` blocks `posthog.com`/`sentry.io`. | Prune dead `import_sessions__upstream_disabled` branch and keep telemetry strictly no-op; verify zero outbound connections at startup. |

#### 3. React Webview (`webview/`)
| Area | Location | Finding | Planned Fix |
|---|---|---|---|
| **Overlapping poll storms** | `page.tsx:L268-271, L1484-1516`, `use-session-history.ts`, `use-session-agents.ts`, `use-journal-diff-summary.ts`, `changes-panel.tsx:L121`, `desktop-tray.ts`, `background-servers-bar.tsx`, `welcome-chat.tsx` | 7+ independent intervals (`2.5s`, `3s`, `4s`, `5s`, `6s`, `12s`, `30s`, `120s`) keep firing even when the desktop window is hidden/minimized, causing steady idle CPU wakeups and redundant WS RPC traffic. | Gate non-critical intervals (`git branch`, `session history`, `changes/journal`, `background servers`) on `document.visibilityState === "visible"` + immediate refresh on focus regain. |
| **Redundant provider catalog fetches** | `page.tsx`, `use-has-connected-provider.ts`, `voice-input-view.tsx`, `settings-view.tsx:L113-118`, `onboarding-view.tsx`, `provider-model-catalog.ts` | 5 call sites fetch `get_provider_catalog` independently with mismatched TTLs (`5s` in `provider-model-catalog.ts` vs `60s` in `settings-view.tsx`). | Consolidate all callers onto `provider-model-catalog.ts` with in-flight promise deduplication and a single invalidation bus. |
| **Uncleaned timers & listeners** | `chat-messages.tsx` (`handleCopyMessage`), `diff-view.tsx:L114-127` (`copyResetTimerRef`), `rogue-mascot/environment.ts:L27-43` (`onResized` unlisten dropped), `use-toast.ts:L56-72` (`TOAST_REMOVE_DELAY = 1_000_000`) | Unmounted components can retain pending timeouts; `watchMinimized` leaks the Tauri `onResized` listener handle; dismissed toasts stay queued ~16.6 minutes. | Add unmount cleanup `useEffect`s to `diff-view.tsx` and `chat-messages.tsx`; store/reuse single `onResized` unlisten in `environment.ts`; lower `TOAST_REMOVE_DELAY` to `5_000ms`. |
| **Dead bundled settings views** | `settings/sections.ts:L46-52`, `settings-view.tsx:L68-73` | `Account`, `Channels`, and `Marketplace` are hidden via `HIDDEN_SECTIONS` but remain imported and bundled. | Keep hidden views out of eager imports (only lazy-load active sections). |

---

### A.2 Hardcoded OpenRouter Assumptions Inventory

Every OpenRouter-specific assumption discovered across the stack that must be decoupled (while keeping OpenRouter untouched as Provider 1):

1. **Dangerous `openai-compatible` fallback limits & vision assumption** — `sdk/packages/llms/src/providers/builtins.ts:L521-525`: `fallbackModelInfo` assigns `contextWindow: 128_000`, `maxInputTokens: 128_000`, and `capabilities: ["streaming", "tools", "images"]` to *every* `openai-compatible` model. On RTX 4070 SUPER 32K local models, this disables compaction until 115K tokens and sends raw image payloads to text-only models.
2. **Stale Anthropic default on OpenRouter builtin** — `sdk/packages/llms/src/providers/builtins.ts:L1031`: `defaultModelId: "anthropic/claude-sonnet-5.5"` (which `rogue-providers.ts` immediately blocks). Update to `"deepseek/deepseek-v4.1-flash"`.
3. **Upstream Cline headers sent to non-OpenRouter endpoints** — `sdk/packages/llms/src/providers/request-headers.ts:L45-50, L158-162`: Only `providerId === "openrouter"` strips `HTTP-Referer: https://cline.bot`, `X-Title: Cline`, `X-CLIENT-TYPE: cline-sdk`. Local providers (`lmstudio`, `strata`) must send zero Cline headers.
4. **OpenRouter-only request body transform** — `sdk/packages/llms/src/providers/vendors/openai-compatible.ts:L229-267`: Handles `openRouterRouting` and `require_parameters: true`, with no local-provider hook for LM Studio `ttl: 600` or Ternary Bonsai `reasoning_effort: "medium"` clamping.
5. **OpenRouter-only key check** — `sidecar/provider-key-check.ts:L25-54`: Hardcodes `GET https://openrouter.ai/api/v1/key`. Must bypass key checks cleanly for `apiKeyOptional: true` local providers and offer loopback `/v1/models` health check instead.
6. **Profile registry & new-session defaults** — `webview/lib/model-profiles.ts:L16-209, L395-406`: Hardcodes `OPENROUTER_PROVIDER_ID`, `openRouterModelId`, static `pricePerMillion`, and `resolveNewSessionModel()` returning OpenRouter exclusively.
7. **Routing engine & spend meter** — `webview/hooks/use-routing-engine.ts:L1-1011`, `webview/components/routing-panel.tsx:L48-109`, `webview/components/views/chat/messages/served-by.tsx:L16-49`: Routing/failover is gated on `OPENROUTER_PROVIDER_ID`; `SpendMeter` displays `"from OpenRouter"` and daily spend caps even when running local `$0` inference; `ServedBy` references `"The provider OpenRouter used"`.
8. **Picker sections & onboarding copy** — `webview/lib/featured-models.ts:L143-176`, `onboarding-view.tsx:L62-64, L542`, `welcome-setup-notice.tsx:L31`, `key-safety-tip.tsx:L6-10`, `web-search-settings.tsx:L6-61`: Assume OpenRouter is the only primary setup path and warn about OpenRouter `$20` key limits.
9. **Error taxonomy & retry copy** — `webview/lib/run-error.ts`, `webview/lib/routing/error-taxonomy.ts:L222-302`, `webview/lib/routing/retry-policy.ts:L88`: Rewrites auth/network/404 errors with `"OpenRouter"` strings and lacks `local_server_offline` / `local_model_not_loaded` classes.

---

### A.3 Legacy Cline Leftovers (`bot.cline.app` / `.cline`) & `AppData\Local\RogueAgent` Isolation Audit

| Severity | Location | Finding | Action |
|---|---|---|---|
| **CRITICAL (Isolation Bug)** | `sidecar/mcp.ts:L322-325` | `seedDefaultMcpServers()` defaults `mcpHome` directly to `join(process.env.LOCALAPPDATA, "RogueAgent", "mcp-home")` and **ignores `ROGUE_AGENT_HOME`**. Isolated runs/tests using `ROGUE_AGENT_HOME=<temp>` would still write `.claude-server-commander/config.json` and `memory.json` into live `%LOCALAPPDATA%\RogueAgent\mcp-home`! | Resolve `process.env.ROGUE_AGENT_HOME ? join(process.env.ROGUE_AGENT_HOME, "mcp-home") : join(process.env.LOCALAPPDATA, "RogueAgent", "mcp-home")`. |
| **High (Branding/IDs)** | `src-tauri/tauri.{dev,beta,nightly}.conf.json:L4` | Still carry `"bot.cline.app.{dev,beta,nightly}"` and `"Cline Dev/Beta/Nightly"`. | Re-anchor to `"dev.rogueagent.desktop.{dev,beta,nightly}"` and `"Rogue Agent Dev/Beta/Nightly"`. |
| **Medium (Leftover Paths/IDs)** | `src-tauri/src/main.rs:L33` (`TRAY_ICON_ID = "cline-code"`), `L1438` (`~/.cline/data` fallback), `src-tauri/Info.plist:L6,8`, `sidecar/client-context.ts:L13-22` (`"Cline Desktop"`), `sidecar/commands.ts` (`~/.cline/worktrees`), `sidecar/paths.ts:L82-98` (`~/.cline/apps/kanban`) | Residual Cline identifiers and `~/.cline` fallbacks in secondary paths. | Remove `~/.cline/data` fallback in `main.rs:L1438` (fail closed onto `ROGUE_AGENT_HOME`/`LOCALAPPDATA/RogueAgent/cline`); update `client-context.ts` to `"rogue-desktop"` / `"Rogue Agent"`; anchor worktrees under `resolveClineDir()/worktrees`. |
| **Verified Safe** | `src-tauri/src/main.rs:L2314-2351` (`isolate_app_data`), `sdk/packages/shared/src/runtime/cloud-guard.ts:L31-40` | `isolate_app_data()` runs at top of `main()`, forces `CLINE_DIR` to `%ROGUE_AGENT_HOME%\cline` or `%LOCALAPPDATA%\RogueAgent\cline`, strips inherited `CLINE_*_DATA_DIR`/`CLINE_MCP_SETTINGS_PATH`, and refuses `~/.cline`. `installRogueCloudGuard()` blocks `cline.bot`, `cline.github.io`, `models.dev`, `api.workos.com`, `posthog.com`, `sentry.io`, `composio.dev` while permitting loopback (`localhost`, `127.0.0.1`). | Preserve as-is; add unit test confirming loopback `localhost:1234` and `127.0.0.1:8080` bypass cloud guard and `ROGUE_AGENT_HOME` isolates both `cline/` and `mcp-home/`. |

---

## Pillar B: Cutting-Edge Agentic Reliability

### B.1 Strict Local-Model JSON Tool-Calling Schemas
- **Audit finding:** `definitions.ts:L289` already advertises clean `ReadFilesInputSchema` rather than the 13-branch `ReadFilesInputUnionSchema` (good!). However, `zodToJsonSchema` (`sdk/packages/shared/src/parse/zod.ts:L21-23`) emits:
  - `anyOf: [{ type: "integer", exclusiveMinimum: 0 }, { type: "null" }]` for `.nullable().optional()` fields (`ReadFileLineRangeSchema`, `EditFileInputSchema.insert_line`, `SkillsInputSchema.args`).
  - Missing `additionalProperties: false` on tool parameter objects.
  - Verbose multi-sentence parameter descriptions (~2,500–4,000 tokens across default tools + MCP tools).
  - Local GGUF constrained samplers (llama.cpp / LM Studio / Strata) stall or emit invalid JSON on `anyOf` nullables and draft-2020 keywords, and quantized models (`Bonsai 27B Q2_0`, `Gemma 4 12B Q4_0`) drift when schemas are permissive.
- **Design:**
  1. Add `normalizeToolSchemaForLocalModel(schema: JsonObject): JsonObject` in `sdk/packages/llms/src/providers/local-schema.ts` and wire it in `ai-sdk.ts` whenever `context.provider.metadata?.localProvider === true`:
     - Collapse `anyOf: [T, { type: "null" }]` to plain `T` (kept absent from `required`).
     - Replace `exclusiveMinimum: 0` on integers with `minimum: 1`; strip `$schema` and unsupported draft-2020 annotations.
     - Enforce `additionalProperties: false` on every `type: "object"` node with `properties`.
     - Compact verbose descriptions for local models to reclaim ~30–40% of schema prompt tokens.
  2. Retain the lenient runtime Zod validation (`ReadFilesInputUnionSchema`, `RunCommandsInputUnionSchema`), `repairMalformedToolCall` (`ai-sdk.ts:L969-1002`), and `recoverFromPlainTextToolCall` (`plain-text-tool-call.ts`) as defense-in-depth, and add Gemma 4 / Qwen3.8 leaked-call fence patterns to `plain-text-tool-call.ts`.

### B.2 Hard Context-Window & Token-Budget Guards
1. **Accurate local context limits (never 128K default):**
   - For `lmstudio` and `strata`, resolve model context in priority order: (a) live server metadata (`loaded_context_length` / `max_context_length` from LM Studio `/api/v0/models` or `/v1/models`), (b) curated local profile default (`32_768` for RTX 4070 SUPER 32K KV budget), (c) user override in provider settings.
   - Cap `maxOutputTokens` on local providers to `min(4_096, floor(contextWindow * 0.25))` instead of `DEFAULT_GATEWAY_MAX_OUTPUT_TOKENS = 32_000`.
2. **Earlier, deterministic-safe compaction on <= 40K windows:**
   - Lower `COMPACTION_TRIGGER_RATIO` from `0.90` to `0.78` when `effectiveMaxInputTokens <= 40_960` (`sdk/packages/core/src/extensions/context/compaction-shared.ts`).
   - Wrap `"agentic"` LLM compaction on local providers with a `20_000ms` timeout that falls back immediately to deterministic `"basic"` compaction so compaction never stalls a 32K session.
3. **Tighter per-tool output caps on local models:**
   - Scale `DEFAULT_MAX_TOOL_RESULT_CHARS` (`message-builder.ts:L30-314`) from `8_000` down to `4_000` chars when `effectiveMaxInputTokens <= 40_960`, spilling excess cleanly to `ToolResultCache`.
4. **Strict per-model modality gating:**
   - Set `capabilities: ["streaming", "tools", "reasoning"]` (NO `"images"`) on `Ternary Bonsai 2.5 27B` and `Qwen3.8-Flash-Next`; set `capabilities: ["streaming", "tools", "images"]` on `Gemma 4 12B Unified`. Ensures `formatMessagesForAiSdk` strips unsupported images cleanly to `IMAGE_UNSUPPORTED_PLACEHOLDER`.

### B.3 Reasoning-Loop Breakers
- **Audit finding:** `ReasoningRunawayWatch` (`sdk/packages/agents/src/reasoning-runaway.ts:L1-116`) only emits a passive notice at `90s` / `6,000` tokens — it **never aborts**. On local quantized reasoning models, a stuck `<think>` loop burns 100% GPU/CPU indefinitely.
- **Design:** Upgrade `ReasoningRunawayWatch` + `AgentRuntime.streamPreparedRequest`:
  1. **Rolling repetition detector:** Track normalized 128-character blocks across streaming reasoning deltas; if the same block repeats `>= 4` times with zero visible output/tool call, trip immediately (`reason: "reasoning_repetition"`).
  2. **Two-stage budget guard (provider-aware):**
     - *Soft notice:* `45s` or `3,000` reasoning tokens on Tier 1 local (`90s` / `6,000` on Cloud & Tier 3 MoE).
     - *Hard abort (default ON for local providers, configurable):* Abort stream via `AbortController` if reasoning hits `8,192` tokens or `180s` with zero visible output or tool call, OR repetition detector trips. Emit structured `reasoning_loop_aborted` event so UI shows a calm factual card (`"Stopped because the model repeated itself while thinking."`) with **Retry** and **Switch model** buttons.
  3. **Tighter mistake ceiling on local models:** Lower `maxConsecutiveMistakes` from `6` to `4` on local sessions (`session-runtime-orchestrator.ts:L472`), and normalize whitespace/path casing in `LoopDetectionTracker` signatures (`loop-detection.ts:L113-162`).

### B.4 Clean Offline & Error States for Local Servers
- Add `local_server_offline` and `local_model_not_loaded` error kinds to `webview/lib/routing/error-taxonomy.ts`.
- In `ai-sdk.ts`, detect loopback connection errors (`ECONNREFUSED`, `ECONNRESET` before headers, `ENOTFOUND` on `localhost`/`127.0.0.1`) and **skip all retries** (`attempts = 1`), returning immediately in `<300ms`.
- Surface exact plain-language guidance in `RoutingBanner`: e.g., `"LM Studio is offline at http://localhost:1234/v1. Start LM Studio or switch to OpenRouter."` with one-click **Switch to OpenRouter** and **Retry** actions.

### B.5 High-Impact Modern Agentic Upgrades
1. **Local KV-Cache Prefix Alignment:** Ensure system prompt, tool list ordering (sorted deterministically by tool name), and workspace metadata block stay byte-identical across turns within a session (no per-turn clocks/random IDs in system prompt) so LM Studio / Strata / llama.cpp KV-cache prefix reuse hits >90% on turns 2..N (dropping 32K prefill from ~15s to <1s). Keep `MessageBuilder`'s 64KB batched stale-file rewrites (`message-builder.ts:L39-41`).
2. **Parallel Read-Only Tool Execution:** Set `maxParallelToolCalls: 4` in `buildCoreSessionConfig` (`sidecar/chat-session.ts:L805-860`) and explicitly tag mutating/stateful tools (`editor`, `apply_patch`, `run_commands`, `browser`, `remember`, `set_plan`, `update_stage`) as `executionMode: "sequential"`, allowing read-only tools (`read_files`, `search_codebase`, `fetch_web_content`, `search_web`) to execute concurrently via existing `Promise.allSettled` batching (`agent-runtime.ts:L2804-2864`).
3. **Cleaner MCP Lifecycle & Lean Local Tool Budget (`AppData\Local\RogueAgent\mcp-home`):**
   - Fix `seedDefaultMcpServers` (`sidecar/mcp.ts:L322-325`) to honor `ROGUE_AGENT_HOME` before `%LOCALAPPDATA%\RogueAgent`.
   - Add a **"Lean tools for local models"** policy (default ON when `contextWindow <= 40_960`): skip injecting heavy optional MCP server tool schemas (`desktop-commander`, `windows-mcp`, `terminator`, etc.) into 32K local sessions unless explicitly toggled ON by the user in session/MCP settings, preserving 4,000–8,000 tokens of context budget for code & reasoning.
   - Add a `restart_mcp_server` sidecar RPC wrapping `InMemoryMcpManager` disconnect/reconnect so a crashed MCP server recovers without restarting the sidecar or Hub.

---

## Pillar C: On-Demand Local LLM Toggle (Zero Idle Footprint)

### C.1 Hardware & Quantization Constraints (Aurora R16 — Non-Negotiable)
- **VRAM Ceiling:** `<= 10.0 GB` usable VRAM (RTX 4070 SUPER 12 GB physical, no iGPU on i7-14700KF -> ~9.8–10.8 GB usable after Windows DWM + Tauri WebView2).
- **32K+ KV Cache Quantization:** Always configure `-ctk q8_0 -ctv q8_0 -fa on` (8-bit K/V cache + Flash Attention) for 32K+ context so KV cache stays ~1.5–2.2 GB instead of 4+ GB.
- **CPU Offload Threading (i7-14700KF):** Always benchmark/run `-t 8` (8 Performance cores only) for Tier 2/3 MoE expert CPU offload — **never `-t 28`**, which thrashes E-cores and saturates DDR5-5200 memory channels.

### C.2 Three-Provider Architecture

| Provider | ID & Endpoint | Models & Strict Quantization / Params | Lifecycle & Zero-Idle Behavior |
|---|---|---|---|
| **1. OpenRouter (Cloud)** | `openrouter` (`https://openrouter.ai/api/v1`) | Existing profiles (`DeepSeek V4.1 Flash`, `Qwen Coder Next`, `Kimi K3.1 Pro`, `MiMo V2.6 Flash`) untouched. | Zero local VRAM/CPU; existing `SpendMeter` & routing engine active. |
| **2. LM Studio (Local Tier 1)** | `lmstudio` (`http://localhost:1234/v1`, `apiKeyOptional: true`, `localProvider: true`) | 1. **`Ternary Bonsai 2.5 27B`**: `Q2_0` / `PQ2_0` for stock LM Studio (`PTQ1_0` **only** if Prism's fork is used). **Hard-lock `reasoning_effort: "medium"`** (NEVER `"low"`, which silently falls back to `"xhigh"`!). Text-only (`images: false`), 32K ctx (`-ctk q8_0 -ctv q8_0 -fa on`).<br>2. **`Gemma 4 12B Unified`**: `QAT Q4_0` (post-June 5, 2026 GGUF). Vision + text (`images: true`), 32K ctx (`-ctk q8_0 -ctv q8_0 -fa on`). | **Native JIT + Auto-Evict + Idle TTL:** Inject `ttl: 600` (10 min) on every LM Studio chat completion payload via `openai-compatible.ts` `transformRequestBody` (CLI equivalent: `lms load --ttl 600`). On explicit toggle OFF LM Studio -> OpenRouter or Strata, trigger best-effort async `lms unload --all` (via sidecar RPC `unload_local_provider`, silently ignored if `lms` not on PATH) so VRAM drops to `0 GB` immediately. |
| **3. Strata (Local Tier 3)** | `strata` (`http://127.0.0.1:8080/v1`, new builtin in `builtins.ts`, `apiKeyOptional: true`, `localProvider: true`) | **`Qwen3.8-Flash-Next`** (125B MoE `IQ2_XS`). Active attention/shared/hot layers in `<= 10.0 GB` VRAM, cold experts in 64 GB DDR5-5200. Launch flags: `-t 8 -ctk q8_0 -ctv q8_0 -fa on`. Text-only (`images: false`), 32K ctx. | **Thin-client HTTP toggle** (see simplicity decision below). Zero idle footprint inside Rogue Agent; on-demand health check only when selected or opened. |

#### Technical Wire Details for `Ternary Bonsai 2.5 27B` & LM Studio `ttl`
In `sdk/packages/llms/src/providers/vendors/openai-compatible.ts`:
- Add `withLocalProviderTransforms(providerId, modelId, body, options)`:
  - When `providerId === "lmstudio"`: set `body.ttl = options?.localIdleTtlSeconds ?? 600` (unless explicitly disabled with `0`).
  - When `isTernaryBonsai27B(modelId)` (case-insensitive match `/bonsai.*2\.5.*27b|ternary[-_ ]?bonsai/i`): force `body.reasoning_effort = "medium"` (override `"low"` / missing / invalid values; never send `"low"`).
- In `webview/lib/model-profiles.ts` & `chat-input-bar.tsx`:
  - Show a read-only `"Effort: Medium (locked)"` chip with plain tooltip (`"Bonsai 2.5 27B requires medium effort; low silently falls back to maximum thinking."`) whenever `Ternary Bonsai 2.5 27B` is selected, preventing the user from selecting `low`.

### C.3 Simplicity Check: Strata (`http://127.0.0.1:8080/v1`) — Thin-Client HTTP Toggle vs. Managed Spawn/Kill

| Criterion | Option A: Thin-Client HTTP Toggle (**Recommended Default**) | Option B: Managed Spawn/Kill in `src-tauri/` |
|---|---|---|
| **Zombie Process & Port 8080 Lock Risk** | **Zero** — Rogue Agent never owns a 40–60 GB MoE server process; app crashes/restarts never leave orphaned port 8080 locks. | **High** — `src-tauri/src/main.rs` already requires 500+ lines of fragile WMI/PowerShell teardown just for sidecar/Hub; killing a 125B MoE process mid-CUDA-alloc risks TDR hangs and locked VRAM/RAM. |
| **Idle Footprint** | **Zero** — no supervisor thread, no background process, no continuous polling. | Requires persistent child monitor + stdout/stderr reader threads. |
| **Startup Latency & Control** | User starts Strata with exact `-t 8 -ctk q8_0 -ctv q8_0 -fa on` flags (copyable one-liner shown right in Rogue Agent when offline), and can keep it warm across Rogue Agent restarts. | Hardcodes binary path, GGUF path, and CLI flags inside Rust/config; brittle across Strata updates. |
| **UX Clarity** | Clear **Online / Offline** dot, live loaded model detection (`GET /v1/models`, 1.5s timeout), copyable launch command + "Check again" button. | Marginal 1-click convenience at high reliability/maintenance cost. |

**Decision:** Default to **Option A (Thin-Client HTTP Toggle)** for Strata. Do **NOT** add a Rust child-process supervisor to `src-tauri/`.

### C.4 Live Health-Check & Uncluttered Status Indicator
- Add a single sidecar RPC `check_local_provider_health({ providerId, baseUrl })` (`GET <baseUrl>/models`, `1_500ms` timeout, loopback-only, returns `{ online: boolean, latencyMs?: number, models: Array<{ id: string, contextLength?: number }>, error?: string }`).
- **Zero idle polling:** Health checks run ONLY: (1) when switching to `lmstudio` or `strata`, (2) when opening the Provider Switcher popover, (3) on manual "Refresh" click, or (4) lazily on window focus if a local provider is currently active. When `openrouter` is active, **zero** requests hit ports `1234` or `8080`.
- **UI Placement:** One compact, calm pill in `AgentHeader` (`[status dot] Provider · Model`), clicking into a clean Provider Switcher popover offering **OpenRouter (Cloud)**, **LM Studio (Local · 1234)**, and **Strata (Local · 8080)** + one-click **Unload VRAM** button when LM Studio is active.

---

## Pillar D: Structural & State UI/UX Audit (Best-in-the-World Quality)

### Brand & Visual System Critique (Observed in `globals.css`, `calm-tokens.css`, `rogue-mascot.css`, `agent-header.tsx`, `tool-approval-panel.tsx`)
Rogue Agent already has strong foundations (dark `#0f1115` canvas, AA muted-text floor, `400ms` approval arming delay, reduced-motion/hidden-window animation pauses, plain-language error disclosure). However, **four concrete fractures** hold it back from best-in-the-world craft:
1. **Palette contradiction (`calm-tokens.css` breaks `globals.css`):** `globals.css:L16-24, L150-168` establishes Rogue Agent's disciplined rule (*charcoal = discretion, blue = disclosure, burnt orange = error only; zero gold, zero purple*). Yet `calm-tokens.css:L27,30,42,45` reintroduces **amber/gold** (`--calm-ask: oklch(0.82 0.13 80)`) and **violet/purple** (`--calm-think: oklch(0.74 0.1 300)`), and defines a third clashing red-orange (`--calm-fail: oklch(0.72 0.16 25)`) alongside `--ra-risk: #d26707` and mascot `--ra-error-on-stage: #f0782a`.
2. **Dual dark surface ladders:** `--neutral-1..5` (`#0f1115` / `#1b1e24` / `#252931`) vs `--calm-s0..s2` (`oklch(0.17..0.25 0.012 255)`) create subtle chroma/value seams between sidebar, header, chat, and progress pane.
3. **Flat Markdown heading scale & crowded header:** `calm-tokens.css:L158-164` forces `h1..h6` all to `14px`, erasing document hierarchy in long answers; `AgentHeader` (`agent-header.tsx:L157-227`) lines up 7 separate action pills in one horizontal strip.
4. **Local cold-start latency blind spot:** `deriveRunProgress` (`lib/run-progress.ts`) jumps straight to `"Thinking"` and warns `"quiet"` at 30s, giving no feedback during LM Studio JIT load or Strata 32K prompt prefill.

### Ranked UI/UX Fixes

#### P0 — Ship-Blocking Polish & Brand Integrity
1. **Unify semantic color & dark surface tokens (`webview/app/calm-tokens.css`, `webview/app/globals.css`, `webview/lib/palette.test.ts`):**
   - Eliminate violet (`--calm-think`) and amber/gold (`--calm-ask`) from `calm-tokens.css`:
     - `--calm-ask` (awaiting user / disclosure) -> Rogue Blue (`#7db8f5` in dark, `#1a6fc7` in light; border `--accent-6`, fill `--accent-2`).
     - `--calm-think` (reasoning meta) -> cool muted slate (`var(--calm-t3)`, never violet).
     - Unify error/risk (`--calm-fail`, `--ra-risk`, `--ra-error-on-stage`) to a single AA-compliant burnt orange (`#e0741f` / `#f0782a` text on `#0f1115` > 6.0:1; `#d26707` solid fills with `#0f1115` ink).
     - Lock `--calm-s0/s1/s2` directly to `var(--neutral-1)` / `var(--neutral-2)` / `var(--neutral-3)` so every dark panel shares one cohesive charcoal ramp.
   - Update `calm-tokens.test.ts` and `palette.test.ts` to assert zero violet/gold hues across *both* stylesheets.
2. **Re-anchor `ToolApprovalPanel` to Blue Disclosure (`webview/components/views/chat/messages/tool-approval-panel.tsx:L122-128`):**
   - Style routine approval cards with restrained charcoal + Rogue Blue accent (`border-[var(--accent-6)] bg-[var(--accent-2)]`, blue `ShieldAlert` icon). Reserve burnt orange (`--ra-risk`) strictly for destructive/elevated risk or error alerts inside the card. Keep `APPROVAL_ARM_DELAY_MS = 400` and factual wording.
3. **De-clutter `AgentHeader` + add quiet Provider/Health Pill (`webview/components/agent-header.tsx`, `webview/components/routing-panel.tsx`):**
   - Merge `Changes` button and `+N / -M` diff-stats badge into one unified compact pill (`Changes +12 -3`).
   - Add one compact Provider/Health pill (`● OpenRouter · DeepSeek Flash` / `● LM Studio · Gemma 4 12B` / `○ Strata · Offline`) with popover switcher.
   - Suppress cloud `SpendMeter` when a local provider is active (show a muted `"Local · $0"` label inside the provider popover rather than burning header width on `$0.00`).
4. **Factual copy audit for errors, spending, permissions & offline local servers (`error-taxonomy.ts`, `run-error.ts`, `routing-panel.tsx`, `onboarding-view.tsx`, `status-flavor.ts`):**
   - Remove OpenRouter-hardcoded error copy when running locally; show exact endpoint, cause, and concrete action buttons.
   - Guarantee mascot/character flavor text is strictly disabled on errors, spend caps, permission/approval prompts, and destructive confirmations (plain factual prose only).

#### P1 — High-Leverage UX, Typography & Motion
5. **Restore scannable Markdown heading hierarchy (`webview/app/calm-tokens.css:L158-164`):**
   - `h1`: `17px` semibold, `h2`: `15.5px` semibold, `h3`: `14px` semibold, `h4–h6`: `13.5px` medium, preserving `13.5px` answer body and `68ch` max-width.
6. **Local TTFT & streaming latency perception (`webview/lib/run-progress.ts`, `webview/components/run-progress-bar.tsx`, `webview/hooks/use-chat-session.ts`):**
   - Distinguish pre-token phases for local providers: `"Connecting to LM Studio..."` -> `"Loading model / reading prompt (Ns)..."` -> `"Thinking..."` -> `"Writing..."`, with live elapsed timer and `tok/s` readouts once tokens stream.
   - Align `use-chat-session.ts` 48ms stream flushes with `requestAnimationFrame` and add `overflow-anchor` / fixed header height on `ReasoningBlock` to eliminate vertical layout jank during streaming.
7. **Unified Provider + Model Switcher Popover (`webview/components/views/chat/chat-input-bar.tsx`, `webview/lib/featured-models.ts`):**
   - Organize popover into 3 clean provider tabs/groups (**OpenRouter Cloud**, **LM Studio Local**, **Strata Local**) with live online/offline status, quantization/vision/context badges (`QAT Q4_0 · Vision · 32K`, `Q2_0 · Medium effort locked · 32K`, `125B MoE IQ2_XS · 32K`), instant switching without clearing composer draft, and a one-click `"Unload VRAM"` button for LM Studio.
8. **Visibility-gated polling & timer leak cleanup (`page.tsx`, `diff-view.tsx`, `chat-messages.tsx`, `environment.ts`, `use-toast.ts`):**
   - Pause non-critical polling while `document.hidden`, fix leaked `setTimeout` / `onResized` handles, and drop toast removal delay from 16.6 min to 5s.

#### P2 — Nice-to-Have Polish
9. **Consistent "Needs You" state token:** Align sidebar session dots (`calm-tokens.css:L84-92`) so `working` = blue, `waiting on you` = `--ra-needs-you` (teal) or blue consistently (no amber dot).
10. **Command Palette local-LLM actions (`webview/lib/palette-actions.ts`):** Add `Cmd/Ctrl+K` shortcuts for `"Switch to OpenRouter"`, `"Switch to LM Studio"`, `"Switch to Strata"`, and `"Unload local model from VRAM"`.
11. **Lazy-split hidden settings modules** (`Account`, `Channels`, `Marketplace`) out of eager settings bundle.

---

## 3. Execution Breakdown for Hydrogen (Atomic Phase 2–4 Checklist)

> **Branching & Data Safety Rule:** Before Task 1, create a new git branch inside `upstream/` off `rogue/no-anthropic` (e.g., `git -C upstream checkout -b feat/local-llm-and-ui-overhaul`). Never modify the outer repo's `main` branch, never touch `_archive`, and never touch live `%LOCALAPPDATA%\RogueAgent\*`.

### Group 1: Core Optimizations & Tech Debt
- [ ] **1.1 Fix `mcp-home` isolation bug (`sidecar/mcp.ts:L322-325`):** Resolve `ROGUE_AGENT_HOME/mcp-home` before `%LOCALAPPDATA%\RogueAgent\mcp-home`; add unit test in `sidecar/mcp.test.ts` verifying `ROGUE_AGENT_HOME` isolates both `cline/` and `mcp-home/`.
- [ ] **1.2 Clean legacy Cline leftovers:** Update `src-tauri/tauri.{dev,beta,nightly}.conf.json` (`dev.rogueagent.desktop.*`), `src-tauri/Info.plist`, `sidecar/client-context.ts` (`"Rogue Agent"`), `sdk/packages/llms/src/providers/builtins.ts:L1031` (OpenRouter default -> `deepseek/deepseek-v4.1-flash`), and `sdk/packages/llms/src/providers/request-headers.ts` (no Cline headers on local/non-OpenRouter providers).
- [ ] **1.3 Fix Rust shell hygiene (`src-tauri/src/`):** Fix dev workspace path lookup (`main.rs:L1089-1164`), add mutex to `app_log::append_capped` (`app_log.rs:L19-38`), add backoff to 5s sidecar health loop (`main.rs:L2449-2457`), remove dead `hide_main_window`, and harden Windows shutdown descendant kill fallback (`main.rs:L413-483`).
- [ ] **1.4 Clean webview timer leaks & visibility-gate polling:** Fix unmount cleanup in `diff-view.tsx:L114-127`, `chat-messages.tsx`, `rogue-mascot/environment.ts:L27-43`, `use-toast.ts:L56-72`; gate background intervals (`page.tsx`, `use-session-history.ts`, `changes-panel.tsx`) on `document.visibilityState === "visible"`; deduplicate `provider-model-catalog.ts` fetches.
- [ ] **1.5 Strict local tool schemas, context/token guards & reasoning-loop breaker:**
  - Add `sdk/packages/llms/src/providers/local-schema.ts` (flatten `anyOf` nullables, `additionalProperties: false`, trim draft-2020 keywords/bloat for `localProvider: true`).
  - Fix `builtins.ts:L521-525` (`fallbackModelInfo` no longer assumes 128K + vision for local providers); cap local `maxOutputTokens <= 4096`; trigger compaction at `0.78` with `20s` agentic-to-basic fallback and `4_000`-char tool output cap for `<= 40K` windows.
  - Upgrade `sdk/packages/agents/src/reasoning-runaway.ts` + `agent-runtime.ts` with n-gram repetition detector + hard local reasoning abort (`8,192` tokens / `180s`).
  - Enable `maxParallelToolCalls: 4` in `sidecar/chat-session.ts` with mutating tools locked to `"sequential"`; add deterministic tool ordering for local KV-cache prefix reuse; add "lean tools" MCP toggle for `<= 40K` local sessions + `restart_mcp_server` RPC.

### Group 2: Local LLM Provider Switcher & Lifecycle Hooks
- [ ] **2.1 Register `strata` builtin & enrich `lmstudio` in `@cline/llms` (`sdk/packages/llms/src/providers/builtins.ts`):**
  - `lmstudio`: `http://localhost:1234/v1`, `metadata: { apiKeyOptional: true, localProvider: true }`.
  - `strata`: `http://127.0.0.1:8080/v1`, `modelsSourceUrl: "http://127.0.0.1:8080/v1/models"`, `metadata: { apiKeyOptional: true, localProvider: true }`.
- [ ] **2.2 Implement local request transforms & fast-fail retries (`sdk/packages/llms/src/providers/vendors/openai-compatible.ts`, `ai-sdk.ts`):**
  - Inject `ttl: 600` for `lmstudio` requests.
  - Hard-lock `reasoning_effort: "medium"` for `Ternary Bonsai 2.5 27B` (never `"low"`).
  - Fail fast (`0` retries) on loopback `ECONNREFUSED`; set `5s` loopback connect timeout and `180s` TTFT/stream idle timeout.
- [ ] **2.3 Add local provider health & VRAM-unload RPCs (`sidecar/commands.ts`, `sidecar/local-providers.ts`):**
  - `check_local_provider_health`: `GET <baseUrl>/models` (1.5s timeout, loopback-only, zero idle polling).
  - `unload_local_provider`: best-effort `lms unload --all` (5s timeout, silently skipped if `lms` absent) called when toggling off LM Studio or clicking "Unload VRAM".
- [ ] **2.4 Wire curated local profiles & offline error taxonomy (`webview/lib/local-providers.ts`, `webview/lib/model-profiles.ts`, `webview/lib/routing/error-taxonomy.ts`):**
  - Curated Tier 1 LM Studio entries (`Ternary Bonsai 2.5 27B` `Q2_0`/`PQ2_0`, locked `medium` effort, text-only; `Gemma 4 12B Unified` `QAT Q4_0`, vision+text) and Tier 3 Strata entry (`Qwen3.8-Flash-Next` 125B MoE `IQ2_XS`, `-t 8 -ctk q8_0 -ctv q8_0 -fa on` launch recipe).
  - Add `local_server_offline` and `local_model_not_loaded` error classes with factual recovery actions (Switch to OpenRouter / Retry / Copy launch command).

### Group 3: UI/UX Overhaul (P0 + P1)
- [ ] **3.1 Unify Rogue Agent dark surfaces & eliminate violet/gold (`webview/app/calm-tokens.css`, `webview/app/globals.css`, `palette.test.ts`, `calm-tokens.test.ts`):**
  - Re-map `--calm-ask` -> Rogue Blue, `--calm-think` -> cool slate, `--calm-fail` -> unified burnt orange (`--ra-risk`), `--calm-s0/s1/s2` -> `--neutral-1/2/3`.
  - Restore Markdown heading scale (`h1: 17px`, `h2: 15.5px`, `h3: 14px`, `h4-h6: 13.5px`).
- [ ] **3.2 Polish `ToolApprovalPanel` & factual error/spending copy (`tool-approval-panel.tsx`, `routing-panel.tsx`, `run-error.ts`, `onboarding-view.tsx`):**
  - Shift routine approval panel to Rogue Blue disclosure; reserve burnt orange for destructive/error states; remove OpenRouter-hardcoded strings on local errors; suppress mascot flavor lines on errors/approvals/spend.
- [ ] **3.3 De-clutter `AgentHeader` & build unified Provider/Health Switcher (`agent-header.tsx`, `chat-input-bar.tsx`, `featured-models.ts`):**
  - Merge `Changes` + diff-stats pill; add compact `[dot] Provider · Model` pill + 3-provider popover (`OpenRouter`, `LM Studio`, `Strata`) with live health status, quantization/VRAM tags, locked-medium effort indicator for Bonsai 27B, and `Unload VRAM` button.
  - Hide cloud `SpendMeter` when local provider is active.
- [ ] **3.4 Improve local TTFT & streaming latency perception (`run-progress.ts`, `run-progress-bar.tsx`, `use-chat-session.ts`, `reasoning-block.tsx`):**
  - Add pre-TTFT local states (`Connecting...` -> `Loading model / reading prompt...`), `tok/s` counter, `requestAnimationFrame`-aligned stream flushing, and layout-stable `ReasoningBlock`.

### Group 4: Build, Isolated Smoke Tests & Live Visual Verification (Mandatory Gate)
- [ ] **4.1 Build & Static Verification:**
  - `bun run --cwd upstream build:sdk`
  - `bun run --cwd upstream/apps/examples/desktop-app typecheck` (confirm 0 errors, then remove `ignoreBuildErrors: true` in `next.config.mjs`)
  - `bun run --cwd upstream/apps/examples/desktop-app test:chat-ui`
  - `bun run --cwd upstream/apps/examples/desktop-app test:settings-ui`
  - `bun run --cwd upstream/apps/examples/desktop-app test:sidecar`
  - `bun run --cwd upstream/apps/examples/desktop-app test:desktop-client`
  - `cargo test --manifest-path upstream/apps/examples/desktop-app/src-tauri/Cargo.toml`
- [ ] **4.2 Isolated Smoke Test Protocol (Zero Touch to Live `%LOCALAPPDATA%\RogueAgent\*`):**
  - Create a disposable sandbox directory (e.g. `$smokeHome = Join-Path $env:TEMP "rogue-smoke-$(Get-Date -Format yyyyMMdd-HHmmss)"`).
  - Launch sidecar/dev app with `$env:ROGUE_AGENT_HOME = $smokeHome` (after Task 1.1 guarantees both `cline/` and `mcp-home/` resolve under `ROGUE_AGENT_HOME`).
  - Verify before & after timestamps/hashes of `%LOCALAPPDATA%\RogueAgent\cline` and `%LOCALAPPDATA%\RogueAgent\mcp-home` are **completely unchanged**.
  - Exercise: (a) OpenRouter provider selected (verify zero traffic to ports 1234/8080), (b) toggle to LM Studio offline -> verify `<300ms` fast-fail offline card, (c) toggle to LM Studio online (if running) -> verify `ttl: 600` + Bonsai `reasoning_effort: "medium"` + `lms unload --all` on toggle off, (d) toggle to Strata offline -> verify copyable `-t 8 -ctk q8_0 -ctv q8_0 -fa on` launch hint and zero zombie processes.
  - Delete `$smokeHome` after tests finish.
- [ ] **4.3 Mandatory Live Visual Verification Gate:**
  - Launch the isolated dev build (`$env:ROGUE_AGENT_HOME = $smokeHome`, `bun run dev:web` on `http://localhost:3125` or Tauri dev window) and inspect live rendered UI + screenshots across:
    1. Dark surface hierarchy (`#0f1115` -> `#1b1e24` -> `#252931`), zero violet/gold leakage, crisp typography hierarchy (`h1/h2/h3` vs body).
    2. Header breathing room at both `720x560` (min window) and `1500x980` (default).
    3. Provider Switcher popover (`OpenRouter` / `LM Studio` / `Strata`), live status dot contrast, Bonsai locked-effort badge, and `Unload VRAM` control.
    4. Approval card (Rogue Blue disclosure) vs error/offline banner (burnt orange), plus live streaming/thinking smoothness with zero layout jank.
- [ ] **4.4 Final Diff Review (Neon):** Hand full `git -C upstream diff --stat` and key diffs back to Orchestrator (Gemini 4 Neon High) before committing/pushing.
