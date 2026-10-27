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
/// running task wins (its prompt already covers quitting); servers only ask
/// when nothing else does.
pub fn decide_close_with_servers(
    running_sessions: u32,
    background_servers: usize,
    prompt_open: bool,
) -> CloseAction {
    match decide_close(running_sessions, prompt_open) {
        CloseAction::Quit if background_servers > 0 => CloseAction::PromptServers,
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

/// Parses `pid,parent_pid` lines (one process per line). Bad lines are skipped.
pub fn parse_process_table(text: &str) -> Vec<(u32, u32)> {
    text.lines()
        .filter_map(|line| {
            let (pid, parent) = line.trim().split_once(',')?;
            Some((pid.trim().parse().ok()?, parent.trim().parse().ok()?))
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
    fn servers_alone_ask_and_a_running_task_wins() {
        assert_eq!(decide_close_with_servers(0, 0, false), CloseAction::Quit);
        assert_eq!(decide_close_with_servers(0, 2, false), CloseAction::PromptServers);
        assert_eq!(decide_close_with_servers(1, 2, false), CloseAction::Prompt);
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
}
