//! Pure decision logic for "Close (X) quits the app" and for finding the
//! processes the Hub daemon started. Kept free of Tauri types so it can be
//! unit tested on any platform (`rustc --test src/close_guard.rs`).

use std::collections::HashSet;

/// Shown when the user closes the window while a task is still running.
pub const CLOSE_PROMPT_TEXT: &str = "A task is still running. Quit anyway?";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// Nothing is running: quit now.
    Quit,
    /// A task is running: ask first.
    Prompt,
    /// Only agent-started servers are running: ask whether to stop them.
    PromptServers,
    /// A task AND servers are running: confirm the task quit first, then ask
    /// whether to stop the servers (wave 13).
    PromptTaskThenServers,
    /// A prompt is already on screen: do nothing (repeated X clicks, Alt+F4).
    Ignore,
}

pub fn decide_close(running_sessions: u32, prompt_open: bool) -> CloseAction {
    if prompt_open {
        CloseAction::Ignore
    } else if running_sessions == 0 {
        CloseAction::Quit
    } else {
        CloseAction::Prompt
    }
}

pub const SERVERS_STOP_LABEL: &str = "Stop and quit";
pub const SERVERS_KEEP_LABEL: &str = "Keep running";
pub const SERVERS_CANCEL_LABEL: &str = "Cancel";

/// Shown when the user closes the window while servers the agent started are
/// still running (and no task is).
pub fn servers_prompt_text(count: usize) -> String {
    if count == 1 {
        "1 server the agent started is still running. Stop it before quitting?".to_string()
    } else {
        format!("{count} servers the agent started are still running. Stop them before quitting?")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerQuitChoice {
    StopAndQuit,
    KeepAndQuit,
    Cancel,
}

/// Maps the dialog answer (custom label, or the plain Yes/No/Cancel some
/// platforms return instead) to a choice. Anything unknown cancels.
pub fn server_quit_choice(answer: &str) -> ServerQuitChoice {
    match answer {
        SERVERS_STOP_LABEL | "Yes" => ServerQuitChoice::StopAndQuit,
        SERVERS_KEEP_LABEL | "No" => ServerQuitChoice::KeepAndQuit,
        _ => ServerQuitChoice::Cancel,
    }
}

/// What a close does once background servers are taken into account. A
/// running task is confirmed first; when servers exist too, the server
/// question follows the task question (wave 13), so quitting a task never
/// skips the stop-or-keep choice.
pub fn decide_close_with_servers(
    running_sessions: u32,
    background_servers: usize,
    prompt_open: bool,
) -> CloseAction {
    match decide_close(running_sessions, prompt_open) {
        CloseAction::Quit if background_servers > 0 => CloseAction::PromptServers,
        CloseAction::Prompt if background_servers > 0 => CloseAction::PromptTaskThenServers,
        other => other,
    }
}

/// The kept servers and everything below them: never killed on quit when the
/// user chose to keep them running.
pub fn kept_tree(table: &[(u32, u32)], keep: &[u32]) -> HashSet<u32> {
    let mut kept: HashSet<u32> = keep.iter().copied().collect();
    for &pid in keep {
        kept.extend(descendants(table, pid));
    }
    kept
}

/// Parses `pid,parent_pid[,start_time]` lines (one process per line). Bad
/// lines are skipped; the optional third column is read by
/// `parse_process_identities`.
#[cfg_attr(not(test), allow(dead_code))]
pub fn parse_process_table(text: &str) -> Vec<(u32, u32)> {
    text.lines()
        .filter_map(|line| {
            let mut parts = line.trim().split(',');
            let pid = parts.next()?.trim().parse().ok()?;
            let parent = parts.next()?.trim().parse().ok()?;
            Some((pid, parent))
        })
        .collect()
}

/// Process start times keyed by pid. Wave 14: a pid alone is not an identity,
/// Windows reuses them. A start time of 0 or a missing one is "unknown" and
/// is left out of the map.
pub type ProcessBorn = std::collections::HashMap<u32, u64>;

#[cfg_attr(not(test), allow(dead_code))]
pub fn parse_process_identities(text: &str) -> ProcessBorn {
    let mut born = ProcessBorn::new();
    for line in text.lines() {
        let mut parts = line.trim().split(',');
        let pid: Option<u32> = parts.next().and_then(|p| p.trim().parse().ok());
        let _parent = parts.next();
        let time: Option<u64> = parts.next().and_then(|t| t.trim().parse().ok());
        if let (Some(pid), Some(time)) = (pid, time) {
            if time != 0 {
                born.insert(pid, time);
            }
        }
    }
    born
}

/// The pids that are still the SAME process as when they were recorded: both
/// start times are known and equal. A reused pid has a newer start time; an
/// unreadable one is not trusted. Only these may be force-ended.
pub fn still_same_process(recorded: &ProcessBorn, now: &ProcessBorn, pids: &[u32]) -> Vec<u32> {
    pids.iter()
        .copied()
        .filter(|pid| match (recorded.get(pid), now.get(pid)) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        })
        .collect()
}

/// Every process below `root` in the parent chain, children before parents so
/// a caller can kill leaves first. `root` itself is not included. Cycle safe
/// (a reused pid can make the table loop).
pub fn descendants(table: &[(u32, u32)], root: u32) -> Vec<u32> {
    let mut seen: HashSet<u32> = HashSet::new();
    seen.insert(root);
    let mut order: Vec<u32> = Vec::new();
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for &(pid, ppid) in table {
            if ppid == parent && pid != 0 && seen.insert(pid) {
                order.push(pid);
                frontier.push(pid);
            }
        }
    }
    order.reverse();
    order
}

/// Processes still below `dead_root` in a FRESH table that are not already in
/// `known`: what the root started after the first table read and before it
/// died. Orphans keep their dead parent's pid on Windows. `own_pid` (this app)
/// is never returned.
pub fn new_descendants(
    table: &[(u32, u32)],
    dead_root: u32,
    known: &[u32],
    own_pid: u32,
) -> Vec<u32> {
    descendants(table, dead_root)
        .into_iter()
        .filter(|pid| *pid != own_pid && !known.contains(pid))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_and_servers_ask_the_task_question_then_the_server_question() {
        assert_eq!(
            decide_close_with_servers(1, 2, false),
            CloseAction::PromptTaskThenServers
        );
        assert_eq!(decide_close_with_servers(1, 0, false), CloseAction::Prompt);
        assert_eq!(
            decide_close_with_servers(0, 2, false),
            CloseAction::PromptServers
        );
        assert_eq!(decide_close_with_servers(1, 2, true), CloseAction::Ignore);
        assert_eq!(decide_close_with_servers(0, 0, false), CloseAction::Quit);
    }

    #[test]
    fn late_respawned_daemon_below_the_dead_sidecar_is_found() {
        // 100 = dead sidecar. 101 was known. 150 is a daemon it respawned
        // after the first table read, 151 hangs below that daemon.
        let t = [(101, 100), (150, 100), (151, 150), (300, 1)];
        let late = new_descendants(&t, 100, &[101], 999);
        assert_eq!(late.len(), 2);
        assert!(late.contains(&150) && late.contains(&151));
        assert!(!late.contains(&101) && !late.contains(&300));
    }

    #[test]
    fn late_sweep_never_returns_this_app_or_unknown_roots() {
        let t = [(999, 100), (150, 100)];
        assert_eq!(new_descendants(&t, 100, &[], 999), vec![150]);
        assert!(new_descendants(&t, 77, &[], 999).is_empty());
    }

    #[test]
    fn servers_alone_ask_and_a_running_task_asks_first() {
        assert_eq!(decide_close_with_servers(0, 0, false), CloseAction::Quit);
        assert_eq!(decide_close_with_servers(0, 2, false), CloseAction::PromptServers);
        // Wave 13 (adapted): the task question first, then the server one.
        assert_eq!(
            decide_close_with_servers(1, 2, false),
            CloseAction::PromptTaskThenServers
        );
        assert_eq!(decide_close_with_servers(0, 2, true), CloseAction::Ignore);
    }

    #[test]
    fn server_prompt_wording_and_answers() {
        assert_eq!(
            servers_prompt_text(1),
            "1 server the agent started is still running. Stop it before quitting?"
        );
        assert_eq!(
            servers_prompt_text(3),
            "3 servers the agent started are still running. Stop them before quitting?"
        );
        assert_eq!(server_quit_choice("Stop and quit"), ServerQuitChoice::StopAndQuit);
        assert_eq!(server_quit_choice("Yes"), ServerQuitChoice::StopAndQuit);
        assert_eq!(server_quit_choice("Keep running"), ServerQuitChoice::KeepAndQuit);
        assert_eq!(server_quit_choice("No"), ServerQuitChoice::KeepAndQuit);
        assert_eq!(server_quit_choice("Cancel"), ServerQuitChoice::Cancel);
        assert_eq!(server_quit_choice("whatever"), ServerQuitChoice::Cancel);
    }

    #[test]
    fn kept_servers_keep_their_children() {
        // 100 hub -> 200 kept server -> 201 its worker ; 100 -> 300 other
        let t = [(200, 100), (201, 200), (300, 100)];
        let kept = kept_tree(&t, &[200]);
        assert!(kept.contains(&200) && kept.contains(&201));
        assert!(!kept.contains(&300) && !kept.contains(&100));
    }

    #[test]
    fn idle_app_quits_on_close() {
        assert_eq!(decide_close(0, false), CloseAction::Quit);
    }

    #[test]
    fn running_task_prompts_before_quitting() {
        assert_eq!(decide_close(1, false), CloseAction::Prompt);
        assert_eq!(decide_close(7, false), CloseAction::Prompt);
    }

    #[test]
    fn second_close_while_prompt_is_open_is_ignored() {
        assert_eq!(decide_close(2, true), CloseAction::Ignore);
        assert_eq!(decide_close(0, true), CloseAction::Ignore);
    }

    #[test]
    fn prompt_text_is_the_agreed_wording() {
        assert_eq!(CLOSE_PROMPT_TEXT, "A task is still running. Quit anyway?");
    }

    #[test]
    fn parses_table_and_skips_garbage() {
        let t = parse_process_table("10,1\r\n11, 10\nnot,a line\n\n12,x\n");
        assert_eq!(t, vec![(10, 1), (11, 10)]);
    }

    #[test]
    fn finds_whole_child_tree_leaves_first_and_excludes_root() {
        // 100 (hub) -> 101 -> 103 ; 100 -> 102 ; 200 unrelated
        let t = [(100, 1), (101, 100), (102, 100), (103, 101), (200, 1)];
        let d = descendants(&t, 100);
        assert_eq!(d.len(), 3);
        assert!(!d.contains(&100) && !d.contains(&200));
        let pos = |p| d.iter().position(|&x| x == p).unwrap();
        assert!(pos(103) < pos(101), "grandchild must come before its parent");
    }

    #[test]
    fn survives_cycles_and_unknown_root() {
        let t = [(5, 6), (6, 5)];
        assert_eq!(descendants(&t, 5), vec![6]);
        assert!(descendants(&t, 99).is_empty());
    }

    #[test]
    fn parses_creation_times_from_a_third_column() {
        let text = "10,1,1337
11,10,0
bad
12,10
";
        assert_eq!(parse_process_table(text), vec![(10, 1), (11, 10), (12, 10)]);
        let born = parse_process_identities(text);
        assert_eq!(born.get(&10), Some(&1337));
        // 0 or a missing column means the start time could not be read.
        assert_eq!(born.get(&11), None);
        assert_eq!(born.get(&12), None);
    }

    #[test]
    fn only_a_process_with_the_same_start_time_may_be_killed() {
        let mut recorded = ProcessBorn::new();
        recorded.extend([(10, 100), (11, 100), (12, 100)]);
        let mut now = ProcessBorn::new();
        // 10 is the same process, 11 now belongs to a newer process, 12 is
        // gone, 13 was never recorded.
        now.extend([(10, 100), (11, 200), (13, 5)]);
        assert_eq!(still_same_process(&recorded, &now, &[10, 11, 12, 13]), vec![10]);
        // A start time that cannot be read now means do not kill.
        assert!(still_same_process(&recorded, &ProcessBorn::new(), &[10]).is_empty());
    }
}
