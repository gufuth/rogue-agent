#!/usr/bin/env python3
"""Regenerate the mascot line manifest and the copy-matrix data.

Source of truth: webview/lib/mascot-lines-source.json (the owner's 214-line
exploration bank, copied verbatim). Every source id must appear in the
manifest exactly once (webview/lib/mascot-lines-manifest.test.ts enforces it).

    python scripts/gen-mascot-lines.py [path-to-ROGUE_AGENT_EXPLORATION_214.json]

With a path, the source copy is refreshed first. Edit the tables below to
change how a line is classified, then rerun.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(HERE, "..", "webview", "lib")
SOURCE = os.path.join(LIB, "mascot-lines-source.json")

if len(sys.argv) > 1:
    with open(sys.argv[1], encoding="utf-8") as src:
        data = json.load(src)
    with open(SOURCE, "w", encoding="utf-8", newline="\n") as out:
        json.dump(data, out, indent=1, ensure_ascii=False)
        out.write("\n")

with open(SOURCE, encoding="utf-8") as src:
    lines = json.load(src)

# ---- slots rotated by the copy matrix (webview/lib/copy-matrix.ts) ----------
# slot -> (ui_slot in the source, canonical pair shown first, ids left out and why)
MATRIX = {
    "listening": ("status.listening", ("Request received", "Taking it in."), {}),
    "working": ("status.working_fallback", ("Working", "Thinking"), {}),
    "approval": (
        "status.approval",
        ("Waiting for your approval", "Review the pending tool call below."),
        {},
    ),
    "done": (
        "status.done",
        ("Run finished", "The result is above."),
        {"S09-04": "live as the earned Done line (lib/status-flavor.ts FLAVORS.done)"},
    ),
    "sessionsEmpty": (
        "sessions.empty",
        ("No sessions yet.", "A remarkably clean record."),
        {},
    ),
    "schedulesEmpty": (
        "schedules.empty",
        ("No schedules yet.", "The calendar's keeping a low profile."),
        {},
    ),
    "aboutSupport": (
        "about.page",
        None,
        {
            "S18-01": "live: the locked tagline",
            "S18-03": "live: the second About caption",
            "S18-05": "packet marks it requires_engineering; held",
            "S18-02": "About keeps two caption lines and a header sub at the owner's request (Nov 4); the provider-key fact is in the About body text",
            "S18-04": "About keeps two caption lines and a header sub at the owner's request (Nov 4)",
        },
    ),
}

# ---- earned character lines (lib/status-flavor.ts) --------------------------
LIVE_EARNED = {
    "S24-01", "S25-01", "S26-01", "S27-01", "S29-01", "S33-01",
    "S34-01", "S35-01", "S36-01", "S37-01", "S39-01", "S41-01",
}
LIVE_OTHER = {
    "S01-01": "welcome heading (locked) and subtitle chosen by the owner (Nov 5)",
    "S17-02": "sign-off quip, once a day (signoff-overlay.tsx SIGNOFF_QUIP)",
    "S18-01": "About tagline (locked)",
    "S18-03": "About second caption",
    "S09-04": "Done earned line, gated to runs of two minutes or more (status-flavor.ts)",
}
# Slots whose wording lives here, not in the owner's 214-line bank (so the
# manifest and its count are untouched). Index 0 is the canonical wording.
# loopGuard: the run kept repeating one call and is asking the owner to
# continue or stop. Plain speech, no jokes (it is a permission-style moment)
# except LG-13, which the owner asked for by name (Nov 5),
# no claim about why or how many times, and nothing about a tool call.
EXTRA_SLOTS = {
    "loopGuard": [
        ("app-canonical", "I'm repeating myself", "Tell me to try something else, or stop."),
        ("LG-01", "Stuck in a loop.", "I keep doing the same thing. Pick what happens next."),
        ("LG-02", "I'm going in circles.", "Should I try another way, or stop?"),
        ("LG-03", "Same step, again.", "Want me to try something else, or stop?"),
        ("LG-04", "That's the same step again.", "I can try something new, or stop. Your call."),
        ("LG-05", "I keep repeating myself.", "Want me to try a different way, or stop?"),
        ("LG-06", "Round and round.", "I'm waiting on you: a new approach, or stop."),
        ("LG-07", "I'm stuck on one step.", "I'll try another way, or stop, as you say."),
        ("LG-08", "Need a steer.", "I'm repeating one step. Another way, or stop here?"),
        ("LG-09", "I stopped to ask.", "I kept repeating one step. Another try, or call it?"),
        ("LG-10", "I keep landing on the same step.", "Should I change tack, or stop?"),
        ("LG-11", "I'm doing it again.", "Same step once more. Switch it up, or stop."),
        ("LG-12", "Pausing for your say.", "I kept trying the same thing. New plan, or stop?"),
        ("LG-13", "I just did the same thing again.", "Time is a flat circle."),
    ],
}
PARTIAL = {
    "S09-05": "the 'result is above' detail is live; the title differs",
    "S12-05": "provider retry notice wording differs; the live notice carries the real seconds",
    "S21-01": "schedule notice says the app must be open; wording differs",
    "S22-01": "About says updates are manual; wording differs",
    "S23-01": "the retry countdown text is live; wording differs",
}
CUT = {
    "S28-01": "cut in copy decisions v3: jokes one state from a failure",
    "S30-01": "cut in copy decisions v3: secret-scan line is not safe to joke about, no ticket",
    "S38-01": "cut in copy decisions v3: needs output-prose inference; builds with warnings earn nothing",
    "S40-01": "cut in copy decisions v3: delete-adjacent and its factual half is false",
    "S17-04": "dropped in copy decisions v3 (sign-off keeps one quip)",
    "S17-06": "dropped in copy decisions v3 (sign-off keeps one quip)",
}

# ---- everything else, by source slot ----------------------------------------
# status, reason, what detection or surface it would need
BY_SLOT = {
    "welcome.alternative_support_future": (
        "held", "the welcome text is locked verbatim; these are placement ideas",
        "an approved second welcome placement",
    ),
    "status.idle_future": (
        "needs_surface", "no card is shown while idle (v3: idle stays silent)",
        "an idle surface that the owner approves",
    ),
    "status.long_run_future": (
        "needs_detection", "",
        "run elapsed over ~10 minutes with the window in the background, plus a rule that never claims progress it cannot know",
    ),
    "status.tool_activity_future": (
        "needs_detection", "",
        "one classified tool call per line (named step, exit code); the earned lines in status-flavor.ts cover the safe ones",
    ),
    "status.approval_wait_future": (
        "needs_detection", "",
        "a timer on a pending tool approval and a rule for how long is long",
    ),
    "status.verified_no_changes_future": (
        "needs_detection", "",
        "proof that a run changed nothing (empty diff and no file writes)",
    ),
    "status.return_future": (
        "needs_detection", "",
        "window refocus after a run finished while unfocused (RETURN_AFTER_AWAY), result visible",
    ),
    "status.error_or_banner": (
        "held", "runtime-owned: the Error card names the real recovery controls; one stable wording under stress (owner can overrule)",
        "",
    ),
    "routing.provider_error_banner": (
        "held", "the routing banner carries the classified provider error and real actions",
        "",
    ),
    "routing.credential_recovery_future": (
        "needs_detection", "", "a credential-failure classifier in the routing engine",
    ),
    "routing.rate_limit_future": (
        "needs_detection", "", "a verified rate-limit classification",
    ),
    "status.retry_notice": (
        "held", "the live retry countdown carries the real seconds and attempt count", "",
    ),
    "status.runtime_interrupt_future": (
        "needs_detection", "", "a runtime interrupt event",
    ),
    "spend_banner_or_meter": (
        "held", "the spend notice carries real figures and where to raise the limit; stays fixed (owner can overrule)",
        "",
    ),
    "stopping_indicator": (
        "held", "the Stopping detail is a runtime fact and always wins", "",
    ),
    "status.away": (
        "held", "the Away card keeps the real runtime detail; the title already says the window is in the background",
        "",
    ),
    "signoff.overlay": (
        "held", "copy decisions v3: sign-off is factual first with one quip a day; no other sign-off rotates",
        "",
    ),
    "about.page": (
        "held", "locked tagline and captions", "",
    ),
    "search.empty_future": (
        "needs_surface", "", "an empty-search state that the app does not render yet",
    ),
    "onboarding.completed": (
        "held", "the done step says the key is saved, not checked (S20-03 wording rule)", "",
    ),
    "onboarding.key_prompt": (
        "needs_surface", "", "the key entry step already has its own labels; needs a copy slot",
    ),
    "onboarding.key_saved": (
        "wired", "", "",
    ),
    "onboarding.key_verification_help": (
        "needs_surface", "", "a Settings key check button to point at",
    ),
    "onboarding.skip_key": (
        "needs_surface", "", "a skip-for-now control on the key step",
    ),
    "notifications.schedule_finished_future": (
        "needs_detection", "", "a success-verified scheduled-run result (failed runs must not get this text)",
    ),
    "notifications.schedule_started_future": (
        "needs_detection", "", "a schedule-started notification",
    ),
    "schedules.approval_policy_warning_future": (
        "needs_surface", "", "a schedule approval-policy warning in the schedule editor",
    ),
    "schedules.created": ("held", "the live notice says the app must be open (S21-01)", ""),
    "schedules.paused": ("needs_surface", "", "a visible paused state with a message slot"),
    "schedules.resumed": ("needs_surface", "", "a resume confirmation message"),
    "about.updates": ("held", "S22-01 is live; the manual-update text is factual", ""),
    "updates.available_future": ("needs_detection", "", "an update check, which the app does not do"),
    "updates.none_future": ("needs_detection", "", "an update check, which the app does not do"),
    "status.connect_future": ("needs_detection", "", "a provider connect event"),
    "status.reconnect_future": ("needs_detection", "", "a provider reconnect event"),
    "status.retry_started_future": ("needs_detection", "", "a retry-started event"),
    "status.retry_wait": ("held", "the live retry countdown carries the real seconds", ""),
    "status.thinking_no_output": (
        "wired", "", "",
    ),
}

# The app is not OpenRouter-only, so S18-02 says "your own provider key".
DETAIL_OVERRIDE = {"S18-02": "Uses your own provider key."}

EVENT_SLOTS_NEEDING_DETECTION = {
    "S31-01": "a persisted-checkpoint event",
    "S32-01": "a context-compaction event",
}


def entry(line):
    lid = line["id"]
    slot = line["ui_slot"]
    base = {"id": lid, "slot": slot, "title": line["title"], "detail": line["detail"]}
    # matrix slots first
    for name, (src_slot, _canon, skip) in MATRIX.items():
        if slot != src_slot:
            continue
        if lid in skip:
            break
        note = "takes turns with the other wordings, least used first"
        if lid in DETAIL_OVERRIDE:
            note += f"; detail shown as: {DETAIL_OVERRIDE[lid]}"
        return {**base, "status": "wired", "where": f"copy-matrix: {name}",
                "reason": note}
    if lid in LIVE_EARNED:
        return {**base, "status": "wired", "where": "status-flavor.ts FLAVORS",
                "reason": "earned by one classified tool call"}
    if lid in LIVE_OTHER:
        return {**base, "status": "wired", "where": LIVE_OTHER[lid], "reason": ""}
    if lid in PARTIAL:
        return {**base, "status": "wired_partial", "where": "app source",
                "reason": PARTIAL[lid]}
    if lid in CUT:
        return {**base, "status": "held", "where": "", "reason": CUT[lid]}
    if lid in EVENT_SLOTS_NEEDING_DETECTION:
        return {**base, "status": "needs_detection", "where": "",
                "reason": "tracked as a ticket in copy decisions v3",
                "needs": EVENT_SLOTS_NEEDING_DETECTION[lid]}
    for name, (src_slot, _canon, skip) in MATRIX.items():
        if slot == src_slot and lid in skip:
            return {**base, "status": "held", "where": "", "reason": skip[lid]}
    status, reason, needs = BY_SLOT[slot]
    out = {**base, "status": status, "where": "", "reason": reason}
    if needs:
        out["needs"] = needs
    if status == "wired":
        out["where"] = "app source"
    return out


manifest = [entry(line) for line in lines]
with open(os.path.join(LIB, "mascot-lines-manifest.json"), "w", encoding="utf-8", newline="\n") as out:
    json.dump(manifest, out, indent=1, ensure_ascii=False)
    out.write("\n")


def ts(value):
    return json.dumps(value, ensure_ascii=False)


by_id = {line["id"]: line for line in lines}
chunks = [
    "// Generated by scripts/gen-mascot-lines.py from mascot-lines-source.json.",
    "// Do not edit by hand: change the generator tables and rerun it.",
    "",
    "export type CopyPair = { id: string; title: string; detail: string };",
    "",
    "/** Index 0 of every slot is the canonical wording. */",
    "export const MATRIX_LINES = {",
]
for name, (src_slot, canon, skip) in MATRIX.items():
    rows = []
    if canon:
        rows.append({"id": "app-canonical", "title": canon[0], "detail": canon[1]})
    for line in lines:
        if line["ui_slot"] == src_slot and line["id"] not in skip:
            rows.append(
                {
                    "id": line["id"],
                    "title": line["title"],
                    "detail": DETAIL_OVERRIDE.get(line["id"], line["detail"]),
                }
            )
    chunks.append(f"\t{name}: [")
    for row in rows:
        chunks.append(
            f"\t\t{{ id: {ts(row['id'])}, title: {ts(row['title'])}, detail: {ts(row['detail'])} }},"
        )
    chunks.append("\t] as readonly CopyPair[],")
for name, rows in EXTRA_SLOTS.items():
    chunks.append(f"	{name}: [")
    for rid, title, detail in rows:
        chunks.append(
            f"		{{ id: {ts(rid)}, title: {ts(title)}, detail: {ts(detail)} }},"
        )
    chunks.append("	] as readonly CopyPair[],")
chunks.append("} as const;")
chunks.append("")
with open(os.path.join(LIB, "copy-matrix-lines.ts"), "w", encoding="utf-8", newline="\n") as out:
    out.write("\n".join(chunks))

from collections import Counter
print(len(lines), "lines;", dict(Counter(item["status"] for item in manifest)))
