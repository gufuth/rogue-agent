#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[macro_use]
mod app_log;
mod close_guard;
#[cfg(target_os = "linux")]
mod linux_webview;
#[cfg(target_os = "macos")]
mod macos_notification;
mod win_telemetry;

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::{
    menu::{MenuBuilder, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, RunEvent, State, WindowEvent,
};
use tauri_plugin_updater::UpdaterExt;

const UPDATE_INITIAL_DELAY: Duration = Duration::from_secs(10);
const UPDATE_CHECK_INTERVAL: Duration = Duration::from_secs(2 * 60 * 60);
const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ICON_ID: &str = "cline-code";
const TRAY_OPEN_MENU_ID: &str = "tray-open";
const TRAY_NEW_SESSION_MENU_ID: &str = "tray-new-session";
const TRAY_SETTINGS_MENU_ID: &str = "tray-settings";
const TRAY_QUIT_MENU_ID: &str = "tray-quit";
/// Tray frames per state, one per Windows small-icon size. The shell asks for
/// SM_CXSMICON (16 px at 100%, 20 at 125%, 24 at 150%, 32 at 200%), so we hand
/// it the frame that matches instead of letting it scale one 64 px bitmap.
#[cfg(not(target_os = "macos"))]
const TRAY_FRAME_SIZES: [u32; 6] = [16, 20, 24, 32, 48, 64];
#[cfg(not(target_os = "macos"))]
macro_rules! tray_frames {
    ($state:literal) => {
        [
            include_bytes!(concat!("../icons/tray/tray-r1-", $state, "-16.png")) as &[u8],
            include_bytes!(concat!("../icons/tray/tray-r1-", $state, "-20.png")),
            include_bytes!(concat!("../icons/tray/tray-r1-", $state, "-24.png")),
            include_bytes!(concat!("../icons/tray/tray-r1-", $state, "-32.png")),
            include_bytes!(concat!("../icons/tray/tray-r1-", $state, "-48.png")),
            include_bytes!(concat!("../icons/tray/tray-r1-", $state, "-64.png")),
        ]
    };
}
#[cfg(not(target_os = "macos"))]
const TRAY_IDLE_FRAMES: [&[u8]; 6] = tray_frames!("idle");
#[cfg(not(target_os = "macos"))]
const TRAY_AWAY_FRAMES: [&[u8]; 6] = tray_frames!("away");
#[cfg(not(target_os = "macos"))]
const TRAY_APPROVAL_FRAMES: [&[u8]; 6] = tray_frames!("approval");
#[cfg(not(target_os = "macos"))]
const TRAY_ERROR_FRAMES: [&[u8]; 6] = tray_frames!("error");

/// Smallest frame at least as large as the wanted pixel size, else the largest.
#[cfg(not(target_os = "macos"))]
fn tray_frame(frames: &[&'static [u8]; 6], wanted_px: u32) -> &'static [u8] {
    let index = TRAY_FRAME_SIZES
        .iter()
        .position(|size| *size >= wanted_px)
        .unwrap_or(TRAY_FRAME_SIZES.len() - 1);
    frames[index]
}

/// The system small-icon size in pixels: 16 logical px times the display scale.
#[cfg(not(target_os = "macos"))]
fn tray_icon_px(app: &tauri::AppHandle) -> u32 {
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.scale_factor())
        .unwrap_or(1.0);
    (16.0 * scale).round().max(16.0) as u32
}
const CHECK_FOR_UPDATES_MENU_ID: &str = "check-for-updates";
const DESKTOP_ACTION_PENDING_EVENT: &str = "desktop-action-pending";
#[cfg(target_os = "macos")]
const EXPORT_DIAGNOSTICS_MENU_ID: &str = "export-diagnostics";
#[cfg(target_os = "macos")]
const VIEW_ZOOM_IN_MENU_ID: &str = "view-zoom-in";
#[cfg(target_os = "macos")]
const VIEW_ZOOM_OUT_MENU_ID: &str = "view-zoom-out";
#[cfg(target_os = "macos")]
const VIEW_ZOOM_RESET_MENU_ID: &str = "view-zoom-reset";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum DesktopAction {
    NewSession,
    OpenSettings,
    CheckForUpdates,
    #[cfg(target_os = "macos")]
    ExportDiagnostics,
    #[cfg(target_os = "macos")]
    ZoomIn,
    #[cfg(target_os = "macos")]
    ZoomOut,
    #[cfg(target_os = "macos")]
    ZoomReset,
    OpenSession {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    /// Approve a pending tool call straight from the toast's Approve button.
    ApproveTool {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "requestId")]
        request_id: String,
        #[serde(rename = "environmentId")]
        environment_id: String,
    },
}

#[derive(Default)]
struct DesktopActionState {
    pending: Mutex<VecDeque<DesktopAction>>,
}

impl DesktopActionState {
    fn enqueue(&self, action: DesktopAction) {
        self.pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push_back(action);
    }

    fn drain(&self) -> Vec<DesktopAction> {
        self.pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .drain(..)
            .collect()
    }
}

struct TrayMenuState {
    status: MenuItem<tauri::Wry>,
    hub_healthy: Mutex<bool>,
    running_sessions: MenuItem<tauri::Wry>,
    // Shared by the tray menu and (on macOS) the application menu; None when
    // this build cannot update itself. Its label follows the updater state.
    check_for_updates: Option<MenuItem<tauri::Wry>>,
}

#[derive(Clone)]
struct AppContext {
    launch_cwd: String,
    workspace_root: String,
    resource_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateStatus {
    state: String,
    version: Option<String>,
    error: Option<String>,
}

impl Default for UpdateStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            version: None,
            error: None,
        }
    }
}

#[derive(Default)]
struct UpdateState {
    status: Mutex<UpdateStatus>,
    // Serializes whole updater cycles. The periodic loop and the on-demand
    // check_for_update_now command run the same check/download/stage cycle;
    // without exclusion, overlapping cycles can download the same bundle
    // concurrently and the later one can overwrite a freshly staged "ready"
    // with "idle"/"error" decided from its stale pre-await snapshot.
    cycle: tokio::sync::Mutex<()>,
    // Windows and Linux: the downloaded-but-not-installed update. On Windows,
    // Update::install launches the NSIS installer and std::process::exit(0)s
    // immediately; on Linux (deb/rpm) it runs `pkexec dpkg -i` / `rpm -U`,
    // which pops a root password prompt. Either way installation must wait
    // for the user-initiated restart instead of running inside the
    // background cycle like it does on macOS.
    #[cfg(not(target_os = "macos"))]
    pending_install: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>,
}

impl UpdateState {
    fn set(&self, state: &str, version: Option<String>, error: Option<String>) {
        if let Ok(mut guard) = self.status.lock() {
            *guard = UpdateStatus {
                state: state.to_string(),
                version,
                error,
            };
        }
    }

    fn snapshot(&self) -> UpdateStatus {
        self.status
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn ready_version(&self) -> Option<String> {
        self.status.lock().ok().and_then(|guard| {
            if guard.state == "ready" {
                guard.version.clone()
            } else {
                None
            }
        })
    }
}

fn tray_status_text(update_status: &UpdateStatus, hub_healthy: bool) -> &'static str {
    match update_status.state.as_str() {
        "checking" => "Status: Checking for Updates",
        "downloading" => "Status: Downloading Update",
        "ready" => "Status: Update Available",
        "error" => "Status: Update Check Failed",
        _ if hub_healthy => "Status: Healthy",
        _ => "Status: Hub Disconnected",
    }
}

// Label for the "Check for Updates..." menu item. While a cycle is in flight
// the item is disabled (see update_menu_item_enabled) and narrates progress;
// once an update is staged it turns into the restart action instead.
fn update_menu_item_text(update_status: &UpdateStatus) -> String {
    match (
        update_status.state.as_str(),
        update_status.version.as_deref(),
    ) {
        ("checking", _) => "Checking for Updates...".to_string(),
        ("downloading", Some(version)) => format!("Downloading Update v{version}..."),
        ("downloading", None) => "Downloading Update...".to_string(),
        ("ready", Some(version)) => format!("Restart to Update to v{version}"),
        ("ready", None) => "Restart to Update".to_string(),
        _ => "Check for Updates...".to_string(),
    }
}

fn update_menu_item_enabled(update_status: &UpdateStatus) -> bool {
    !matches!(update_status.state.as_str(), "checking" | "downloading")
}

fn running_sessions_text(running_sessions: u32) -> String {
    match running_sessions {
        1 => "1 session running".to_string(),
        count => format!("{count} sessions running"),
    }
}

// app_name is package_info().name (the configured productName), so beta
// builds ("Cline Beta") identify themselves in the tooltip too.
fn tray_tooltip_text(app_name: &str, running_sessions: u32, pending_approvals: u32) -> String {
    if pending_approvals > 0 {
        let noun = if pending_approvals == 1 {
            "approval"
        } else {
            "approvals"
        };
        format!("{app_name} — {pending_approvals} {noun} waiting")
    } else if running_sessions == 0 {
        app_name.to_string()
    } else {
        format!("{app_name} — {}", running_sessions_text(running_sessions))
    }
}

fn tray_badge_text(running_sessions: u32) -> Option<String> {
    (running_sessions > 0).then(|| running_sessions.to_string())
}

fn refresh_tray_status(app: &tauri::AppHandle, update_state: &UpdateState) {
    let tray_menu = app.state::<TrayMenuState>();
    let hub_healthy = tray_menu
        .hub_healthy
        .lock()
        .map(|healthy| *healthy)
        .unwrap_or(false);
    let update_status = update_state.snapshot();
    let _ = tray_menu
        .status
        .set_text(tray_status_text(&update_status, hub_healthy));
    if let Some(item) = &tray_menu.check_for_updates {
        let _ = item.set_text(update_menu_item_text(&update_status));
        let _ = item.set_enabled(update_menu_item_enabled(&update_status));
    }
}

fn set_update_status(
    app: &tauri::AppHandle,
    update_state: &UpdateState,
    state: &str,
    version: Option<String>,
    error: Option<String>,
) {
    update_state.set(state, version, error);
    refresh_tray_status(app, update_state);
}

// Rogue Agent never updates itself: no check, no download, no restart to apply.
// The installer you run is the only way a new build arrives.
fn updates_enabled(_app: &tauri::AppHandle) -> bool {
    false
}

async fn check_and_install_update(app: &tauri::AppHandle, state: &UpdateState) {
    if !updates_enabled(app) {
        return;
    }
    let _cycle = state.cycle.lock().await;
    // An update that already finished downloading only needs a restart; keep
    // reporting "ready" instead of flipping back to transient states unless a
    // newer version shows up. Reading it under the cycle lock makes the
    // snapshot authoritative for this whole cycle.
    let ready_version = state.ready_version();
    if ready_version.is_none() {
        set_update_status(app, state, "checking", None, None);
    }

    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(error) => {
            set_update_status(app, state, "error", None, Some(error.to_string()));
            return;
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            if ready_version.as_deref() == Some(version.as_str()) {
                return;
            }
            set_update_status(app, state, "downloading", Some(version.clone()), None);
            // macOS: install right away — it only swaps the .app on disk and
            // the running app keeps going until the user restarts. Windows
            // and Linux: download only, because install() launches the NSIS
            // installer and exits the process on the spot (Windows) or asks
            // for the root password via pkexec (Linux deb/rpm); the staged
            // bytes are installed by restart_to_apply_update instead.
            #[cfg(target_os = "macos")]
            match update.download_and_install(|_, _| {}, || {}).await {
                Ok(()) => set_update_status(app, state, "ready", Some(version), None),
                Err(error) => {
                    set_update_status(app, state, "error", Some(version), Some(error.to_string()))
                }
            }
            #[cfg(not(target_os = "macos"))]
            match update.download(|_, _| {}, || {}).await {
                Ok(bytes) => {
                    if let Ok(mut pending) = state.pending_install.lock() {
                        *pending = Some((update, bytes));
                    }
                    set_update_status(app, state, "ready", Some(version), None);
                }
                Err(error) => {
                    set_update_status(app, state, "error", Some(version), Some(error.to_string()))
                }
            }
        }
        Ok(None) => {
            if ready_version.is_none() {
                set_update_status(app, state, "idle", None, None);
            }
        }
        Err(error) => {
            if ready_version.is_none() {
                set_update_status(app, state, "error", None, Some(error.to_string()));
            }
        }
    }
}

async fn run_update_loop(app: tauri::AppHandle, state: Arc<UpdateState>) {
    tokio::time::sleep(UPDATE_INITIAL_DELAY).await;
    loop {
        check_and_install_update(&app, &state).await;
        tokio::time::sleep(UPDATE_CHECK_INTERVAL).await;
    }
}

/// Lock order: `process` may be held while acquiring `ws_endpoint`, never
/// the reverse. Anything that touches both (including stop()) must either
/// nest in that order or take them strictly sequentially.
#[derive(Default)]
struct DesktopBackendState {
    ws_endpoint: Mutex<Option<String>>,
    process: Mutex<Option<Child>>,
    shutting_down: AtomicBool,
    /// Bundled CLI used to stop the Hub daemon this app owns when it exits.
    hub_cli: Mutex<Option<PathBuf>>,
    #[cfg(windows)]
    child_job: Mutex<Option<win32_proc::WindowsJobGuard>>,
}

impl DesktopBackendState {
    fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(AtomicOrdering::Acquire)
    }

    fn stop(&self) {
        self.stop_keeping(&[]);
    }

    /// `keep`: servers the user chose to leave running; they and their
    /// children are left out of the exit-time cleanup.
    #[cfg_attr(unix, allow(unused_variables))]
    fn stop_keeping(&self, keep: &[u32]) {
        self.shutting_down.store(true, AtomicOrdering::Release);
        #[cfg(windows)]
        if !keep.is_empty() {
            if let Ok(job_guard) = self.child_job.lock() {
                if let Some(job) = job_guard.as_ref() {
                    let _ = job.disarm_kill_on_close();
                }
            }
        }

        if let Ok(mut process_guard) = self.process.lock() {
            if let Some(child) = process_guard.as_mut() {
                // Windows terminates the sidecar outright, so its own exit
                // handler never runs: stop the Hub daemon it owns, or the
                // daemon outlives the app and keeps a stale environment.
                #[cfg(not(unix))]
                {
                    // One process-table read serves both trees: the sidecar's
                    // own children and the Hub daemon's (the agent's servers).
                    let (table, born) = snapshot_process_table_with_times();
                    let sidecar_pid = child.id();
                    let mut doomed = close_guard::descendants(&table, sidecar_pid);
                    let hub_plan = self.plan_owned_hub_stop(sidecar_pid, &table);
                    if let Some(plan) = &hub_plan {
                        doomed.extend(plan.tree.iter().copied());
                    }
                    let kept = close_guard::kept_tree(&table, keep);
                    doomed.retain(|pid| !kept.contains(pid));
                    // The sidecar goes FIRST. A running session inside it
                    // reconnects when its Hub vanishes, and the reconnect
                    // starts a new daemon. Stopping the Hub while the sidecar
                    // was still alive left a fresh daemon behind (installed
                    // build 10, 2 of 2 quits during a task). With the sidecar
                    // gone nothing can respawn the Hub. Reaping the child
                    // also releases the bundled CLI's file lock for the
                    // update-restart path.
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(plan) = hub_plan {
                        self.run_hub_stop(plan.cli, &plan.marker_path);
                    }
                    // Wave 14: only processes that still have the start time
                    // they had in the table read; a reused pid is left alone.
                    if table.is_empty() && keep.is_empty() {
                        app_log!("[desktop-backend] process table snapshot empty; killing sidecar tree via taskkill fallback");
                        #[cfg(windows)]
                        {
                            let mut cmd = Command::new(taskkill_exe());
                            cmd.args(["/PID", &sidecar_pid.to_string(), "/T", "/F"]);
                            hide_console_window(&mut cmd);
                            let _ = cmd.output();
                        }
                    } else {
                        kill_processes_verified(&doomed, &born);
                    }
                    // Whatever the sidecar started between the table read and
                    // its death is an orphan whose parent pid is still the dead
                    // sidecar's. End those too (second table read, same 3 s
                    // bound; skipped when the first read came back empty).
                    if !table.is_empty() {
                        let (late_table, late_born) = snapshot_process_table_with_times();
                        let late: Vec<u32> = close_guard::new_descendants(
                            &late_table,
                            sidecar_pid,
                            &doomed,
                            std::process::id(),
                        )
                        .into_iter()
                        .filter(|pid| !kept.contains(pid))
                        .collect();
                        kill_processes_verified(&late, &late_born);
                    }
                }
                // Quit runs this on the main thread (on macOS inside
                // applicationWillTerminate:, where blocking beach-balls the
                // app), so signal the sidecar and return without waiting.
                // SIGTERM triggers its own bounded graceful shutdown
                // (SHUTDOWN_TIMEOUT_MS in sidecar/index.ts), after which it
                // exits itself, finishing session persistence as an orphan.
                #[cfg(unix)]
                let _ = Command::new("kill").arg(child.id().to_string()).status();
            }
            *process_guard = None;
        }

        if let Ok(mut endpoint_guard) = self.ws_endpoint.lock() {
            *endpoint_guard = None;
        }
        #[cfg(windows)]
        if let Ok(mut job_guard) = self.child_job.lock() {
            if let Some(job) = job_guard.take() {
                let _ = job.disarm_kill_on_close();
            }
        }
    }
}

/// What to run to stop the Hub daemon this app owns, and what hangs below it.
#[cfg_attr(unix, allow(dead_code))]
struct HubStopPlan {
    cli: PathBuf,
    marker_path: PathBuf,
    tree: Vec<u32>,
}

impl DesktopBackendState {
    /// Works out how to stop the Hub daemon recorded as owned by
    /// `sidecar_pid` (bundled CLI `hub stop`, run later, at most
    /// `HUB_STOP_TIMEOUT`). Returns `None` unless the ownership marker names
    /// exactly this sidecar, so a daemon owned by another app instance or by an
    /// unrelated Cline client is never touched.
    #[cfg_attr(unix, allow(dead_code))]
    fn plan_owned_hub_stop(&self, sidecar_pid: u32, table: &[(u32, u32)]) -> Option<HubStopPlan> {
        let cli = self.hub_cli.lock().ok().and_then(|guard| guard.clone())?;
        let data_dir = resolve_data_dir()?;
        let marker_path = hub_owner_marker_path(&data_dir);
        let marker = read_hub_owner_marker(&marker_path)?;
        if !marker_owned_by(&marker, sidecar_pid) {
            return None;
        }
        // Everything the daemon started (the agent's background servers) is a
        // child of it. Record the tree now, while the daemon is alive and the
        // table is current; the pids are ended after `hub stop`.
        let own = std::process::id();
        let tree: Vec<u32> = if marker.hub_pid == 0 || marker.hub_pid == own {
            Vec::new()
        } else {
            let mut pids = vec![marker.hub_pid];
            pids.extend(
                close_guard::descendants(table, marker.hub_pid)
                    .into_iter()
                    .filter(|pid| *pid != own && *pid != marker.hub_pid),
            );
            pids
        };
        Some(HubStopPlan {
            cli,
            marker_path,
            tree,
        })
    }

    #[cfg_attr(unix, allow(dead_code))]
    fn run_hub_stop(&self, cli: PathBuf, marker_path: &Path) {
        let mut command = Command::new(cli);
        command
            .args(["hub", "stop"])
            .env("CLINE_NO_AUTO_UPDATE", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console_window(&mut command);
        let Ok(mut stopper) = command.spawn() else {
            return;
        };
        let started = Instant::now();
        loop {
            match stopper.try_wait() {
                Ok(Some(status)) => {
                    if status.success() {
                        let _ = fs::remove_file(marker_path);
                    }
                    return;
                }
                Ok(None) if started.elapsed() < HUB_STOP_TIMEOUT => {
                    thread::sleep(Duration::from_millis(50));
                }
                _ => {
                    let _ = stopper.kill();
                    let _ = stopper.wait();
                    return;
                }
            }
        }
    }
}

/// Runs a command with piped stdout and returns what it printed, or None when
/// it cannot start or does not finish in time (the child is then killed).
/// Wave 13: stdout is drained on its own thread WHILE waiting. Reading only
/// after the child exited let a long listing fill the pipe, block the child
/// and turn into a false timeout with an empty table.
#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
fn run_capture_with_timeout(mut command: Command, limit: Duration) -> Option<String> {
    let mut child = command.spawn().ok()?;
    let mut out = child.stdout.take()?;
    // Wave 30: the reader fills a shared buffer and flags when the pipe closes.
    // After the child exits, a grandchild that inherited the pipe can keep it
    // open for a long time; waiting for it with `join` hung this call. Now the
    // wait after exit is short and what was already read is returned.
    let collected = std::sync::Arc::new(Mutex::new(Vec::<u8>::new()));
    let (closed_tx, closed_rx) = std::sync::mpsc::channel::<()>();
    let sink = std::sync::Arc::clone(&collected);
    thread::spawn(move || {
        use std::io::Read;
        let mut chunk = [0u8; 4096];
        loop {
            match out.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    if let Ok(mut bytes) = sink.lock() {
                        bytes.extend_from_slice(&chunk[..count]);
                    }
                }
            }
        }
        let _ = closed_tx.send(());
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < limit => {
                thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                // The reader thread ends by itself when the pipe finally closes.
                return None;
            }
        }
    }
    let _ = closed_rx.recv_timeout(Duration::from_secs(2));
    let bytes = collected.lock().ok()?.clone();
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(windows)]
mod win32_proc {
    use super::close_guard;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};

    type Handle = *mut c_void;
    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct FileTime {
        pub low: u32,
        pub high: u32,
    }

    impl FileTime {
        fn as_u64(self) -> u64 {
            ((self.high as u64) << 32) | (self.low as u64)
        }
    }

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct JobObjectBasicLimitInformation {
        pub per_process_user_time_limit: i64,
        pub per_job_user_time_limit: i64,
        pub limit_flags: u32,
        pub minimum_working_set_size: usize,
        pub maximum_working_set_size: usize,
        pub active_process_limit: u32,
        pub affinity: usize,
        pub priority_class: u32,
        pub scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct IoCounters {
        pub read_operation_count: u64,
        pub write_operation_count: u64,
        pub other_operation_count: u64,
        pub read_transfer_count: u64,
        pub write_transfer_count: u64,
        pub other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct JobObjectExtendedLimitInformation {
        pub basic_limit_information: JobObjectBasicLimitInformation,
        pub io_info: IoCounters,
        pub process_memory_limit: usize,
        pub job_memory_limit: usize,
        pub peak_process_memory_used: usize,
        pub peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(security_attributes: *mut c_void, name: *const u16) -> Handle;
        fn SetInformationJobObject(
            job: Handle,
            info_class: u32,
            info: *const c_void,
            info_len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn CloseHandle(object: Handle) -> i32;
        fn CreateToolhelp32Snapshot(flags: u32, th32_process_id: u32) -> Handle;
        fn Process32FirstW(snapshot: Handle, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: Handle, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> Handle;
        fn GetProcessTimes(
            process: Handle,
            creation_time: *mut FileTime,
            exit_time: *mut FileTime,
            kernel_time: *mut FileTime,
            user_time: *mut FileTime,
        ) -> i32;
    }

    fn is_invalid_handle(handle: Handle) -> bool {
        handle.is_null() || handle == (-1isize as Handle)
    }

    pub struct WindowsJobGuard {
        handle: Handle,
    }

    unsafe impl Send for WindowsJobGuard {}
    unsafe impl Sync for WindowsJobGuard {}

    impl WindowsJobGuard {
        pub fn new() -> Option<Self> {
            let handle = unsafe { CreateJobObjectW(std::ptr::null_mut(), std::ptr::null()) };
            if is_invalid_handle(handle) {
                return None;
            }
            let guard = Self { handle };
            if !guard.set_limit_flags(
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK,
            ) {
                return None;
            }
            Some(guard)
        }

        fn set_limit_flags(&self, flags: u32) -> bool {
            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags = flags;
            let ok = unsafe {
                SetInformationJobObject(
                    self.handle,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    &info as *const _ as *const c_void,
                    size_of::<JobObjectExtendedLimitInformation>() as u32,
                )
            };
            ok != 0
        }

        pub fn disarm_kill_on_close(&self) -> bool {
            self.set_limit_flags(0)
        }

        pub fn assign_pid(&self, pid: u32) -> bool {
            if pid == 0 {
                return false;
            }
            let proc_handle =
                unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
            if is_invalid_handle(proc_handle) {
                return false;
            }
            let ok = unsafe { AssignProcessToJobObject(self.handle, proc_handle) };
            unsafe {
                CloseHandle(proc_handle);
            }
            ok != 0
        }
    }

    impl Drop for WindowsJobGuard {
        fn drop(&mut self) {
            if !is_invalid_handle(self.handle) {
                unsafe {
                    CloseHandle(self.handle);
                }
            }
        }
    }

    pub fn read_process_creation_time(pid: u32) -> Option<u64> {
        if pid == 0 {
            return None;
        }
        let proc_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if is_invalid_handle(proc_handle) {
            return None;
        }
        let mut created = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let ok = unsafe {
            GetProcessTimes(
                proc_handle,
                &mut created,
                &mut exit,
                &mut kernel,
                &mut user,
            )
        };
        unsafe {
            CloseHandle(proc_handle);
        }
        if ok == 0 {
            None
        } else {
            let ft = created.as_u64();
            (ft > 0).then_some(ft)
        }
    }

    pub fn snapshot_process_table_with_times() -> (Vec<(u32, u32)>, close_guard::ProcessBorn) {
        let mut table = Vec::new();
        let mut born = close_guard::ProcessBorn::new();
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if is_invalid_handle(snap) {
            return (table, born);
        }
        let mut entry: ProcessEntry32W = unsafe { zeroed() };
        entry.dw_size = size_of::<ProcessEntry32W>() as u32;
        if unsafe { Process32FirstW(snap, &mut entry) } != 0 {
            loop {
                let pid = entry.th32_process_id;
                let ppid = entry.th32_parent_process_id;
                if pid != 0 {
                    table.push((pid, ppid));
                    if let Some(ft) = read_process_creation_time(pid) {
                        born.insert(pid, ft);
                    }
                }
                if unsafe { Process32NextW(snap, &mut entry) } == 0 {
                    break;
                }
            }
        }
        unsafe {
            CloseHandle(snap);
        }
        (table, born)
    }
}

/// `(pid, parent_pid)` for every running process, plus each process's start
/// time (wave 14: the identity a pid alone cannot give, because Windows reuses
/// pids). Windows only; uses native Win32 ToolHelp + GetProcessTimes FFI.
#[cfg(windows)]
fn snapshot_process_table_with_times() -> (Vec<(u32, u32)>, close_guard::ProcessBorn) {
    win32_proc::snapshot_process_table_with_times()
}

#[cfg(not(windows))]
fn snapshot_process_table_with_times() -> (Vec<(u32, u32)>, close_guard::ProcessBorn) {
    (Vec::new(), close_guard::ProcessBorn::new())
}

#[cfg(all(test, windows))]
fn snapshot_process_table() -> Vec<(u32, u32)> {
    snapshot_process_table_with_times().0
}

/// Wave 27: a Windows tool by its full path under SYSTEMROOT (for example
/// `System32\taskkill.exe`), so a copy earlier on PATH is never run in its
/// place. Without SYSTEMROOT it falls back to the bare file name.
#[cfg(windows)]
fn system_path(system_root: Option<&std::ffi::OsStr>, relative: &str) -> PathBuf {
    match system_root {
        Some(root) if !root.is_empty() => Path::new(root).join(relative),
        _ => PathBuf::from(
            Path::new(relative)
                .file_name()
                .unwrap_or(std::ffi::OsStr::new(relative)),
        ),
    }
}

#[cfg(windows)]
fn system_exe(relative: &str) -> PathBuf {
    system_path(std::env::var_os("SystemRoot").as_deref(), relative)
}

#[cfg(windows)]
#[allow(dead_code)]
fn powershell_exe() -> PathBuf {
    system_exe(r"System32\WindowsPowerShell\v1.0\powershell.exe")
}

#[cfg(windows)]
fn taskkill_exe() -> PathBuf {
    system_exe(r"System32\taskkill.exe")
}

/// Wave 27: the pid lookup runs in batches so a very large process tree never
/// makes one command line too long.
#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
const PID_BATCH: usize = 50;

#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
fn pid_batches(pids: &[u32]) -> Vec<&[u32]> {
    pids.chunks(PID_BATCH).collect()
}

#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
fn pid_filter(pids: &[u32]) -> String {
    pids.iter()
        .map(|pid| format!("ProcessId={pid}"))
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// Start times of just these pids, read now. Pids that are gone, or whose
/// start time cannot be read, are missing from the answer. A batch that cannot
/// be read is missing too, which only ever means "not killed" to the callers.
#[cfg(windows)]
fn read_creation_times(pids: &[u32]) -> close_guard::ProcessBorn {
    let mut all = close_guard::ProcessBorn::new();
    for &pid in pids {
        if let Some(ft) = win32_proc::read_process_creation_time(pid) {
            all.insert(pid, ft);
        }
    }
    all
}

#[cfg(not(windows))]
fn read_creation_times(_pids: &[u32]) -> close_guard::ProcessBorn {
    close_guard::ProcessBorn::new()
}

/// Wave 14: ends only the pids that are STILL the process they were when
/// recorded. The start time is read again right before the kill; a different
/// one (the pid was reused) or an unreadable one means the pid is left alone.
fn kill_processes_verified(pids: &[u32], recorded: &close_guard::ProcessBorn) {
    if pids.is_empty() {
        return;
    }
    let now = read_creation_times(pids);
    let safe = close_guard::still_same_process(recorded, &now, pids);
    kill_processes(&safe);
}

fn kill_process_trees_verified(pids: &[u32], recorded: &close_guard::ProcessBorn) {
    if pids.is_empty() {
        return;
    }
    let now = read_creation_times(pids);
    let safe = close_guard::still_same_process(recorded, &now, pids);
    kill_process_trees(&safe);
}

/// Force-ends exactly these pids in one `taskkill /F` call. No `/T`: the list
/// already holds the whole tree, and `/T` would widen the damage if a pid were
/// reused while `hub stop` ran. Pids that already exited are reported and
/// skipped by taskkill. Never matches by image name.
#[cfg(windows)]
fn kill_processes(pids: &[u32]) {
    if pids.is_empty() {
        return;
    }
    let mut command = Command::new(taskkill_exe());
    command.arg("/F");
    for pid in pids {
        command.args(["/PID", &pid.to_string()]);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_console_window(&mut command);
    if let Ok(mut child) = command.spawn() {
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if started.elapsed() < Duration::from_secs(5) => {
                    thread::sleep(Duration::from_millis(25));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            }
        }
    }
}

#[cfg(not(windows))]
fn kill_processes(_pids: &[u32]) {}

/// Running-task count mirrored from the webview, and whether the "quit
/// anyway?" prompt is on screen. Read by the window-close handler.
#[derive(Default)]
struct CloseGuardState {
    running_sessions: AtomicU32,
    prompt_open: AtomicBool,
    minimize_to_tray: AtomicBool,
    /// Pids of servers the agent started that are still running, mirrored from
    /// the webview's background-servers list (verified by start token there).
    background_servers: Mutex<Vec<u32>>,
    /// Servers the user chose to keep running when quitting: the exit-time
    /// cleanup leaves them (and what hangs below them) alone.
    keep_on_quit: Mutex<Vec<u32>>,
    /// Wave 14: start time of each server pid, read by this app itself the
    /// first time it learns the pid. A pid with no recorded start time is
    /// never force-ended.
    server_identity: Mutex<close_guard::ProcessBorn>,
}

#[tauri::command]
fn set_minimize_to_tray(close_guard: State<'_, CloseGuardState>, enabled: bool) {
    close_guard
        .minimize_to_tray
        .store(enabled, AtomicOrdering::Release);
}

#[tauri::command]
async fn set_background_servers(
    close_guard: State<'_, CloseGuardState>,
    pids: Vec<u32>,
) -> Result<(), String> {
    let pids: Vec<u32> = pids.into_iter().filter(|pid| *pid != 0).collect();
    let known: close_guard::ProcessBorn = close_guard
        .server_identity
        .lock()
        .map(|map| map.clone())
        .unwrap_or_default();
    let missing: Vec<u32> = pids
        .iter()
        .copied()
        .filter(|pid| !known.contains_key(pid))
        .collect();
    let learned = if missing.is_empty() {
        close_guard::ProcessBorn::new()
    } else {
        // The process table read runs a child process: keep it off the main thread.
        tauri::async_runtime::spawn_blocking(move || read_creation_times(&missing))
            .await
            .map_err(|error| error.to_string())?
    };
    if let Ok(mut identity) = close_guard.server_identity.lock() {
        identity.retain(|pid, _| pids.contains(pid));
        for (pid, time) in learned {
            identity.entry(pid).or_insert(time);
        }
    }
    if let Ok(mut servers) = close_guard.background_servers.lock() {
        *servers = pids;
    }
    Ok(())
}

/// Ends each pid and its whole tree (`taskkill /T /F`), one call per pid.
#[cfg(windows)]
fn kill_process_trees(pids: &[u32]) {
    for pid in pids {
        let mut command = Command::new(taskkill_exe());
        command
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console_window(&mut command);
        if let Ok(mut child) = command.spawn() {
            let started = Instant::now();
            while matches!(child.try_wait(), Ok(None)) && started.elapsed() < Duration::from_secs(5) {
                thread::sleep(Duration::from_millis(25));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(not(windows))]
fn kill_process_trees(pids: &[u32]) {
    for pid in pids {
        let _ = Command::new("kill").args(["-TERM", &format!("-{pid}")]).status();
        let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).status();
    }
}

/// Quit the app. The window is hidden first: exit runs the backend shutdown
/// on this thread (a few seconds at worst), and a visible frozen window reads
/// as "Not Responding".
fn quit_application(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.hide();
    }
    app.exit(0);
}

/// Event the webview listens for to play the sign-off figure before quitting.
const SIGNOFF_EVENT: &str = "rogue-signoff";
/// Upper bound on the sign-off: the webview normally calls `quit_app` as soon
/// as the animation ends (about 3.4 s); this guarantees the quit even if the
/// page never answers.
const SIGNOFF_MAX: Duration = Duration::from_millis(3600);
static SIGNING_OFF: AtomicBool = AtomicBool::new(false);

/// The plain "nothing is running" quit: tell the webview to play the sign-off
/// (the operative tips his hat and walks off), then quit. Forced or prompted
/// quits skip it. A hidden or minimized window quits at once; the animation
/// would have no one to see it.
fn quit_with_signoff(app: &tauri::AppHandle) {
    if SIGNING_OFF.swap(true, AtomicOrdering::AcqRel) {
        return;
    }
    let watching = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .map(|window| {
            window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false)
        })
        .unwrap_or(false);
    if !watching || app.emit(SIGNOFF_EVENT, ()).is_err() {
        quit_application(app);
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(SIGNOFF_MAX);
        quit_application(&app);
    });
}

/// Close (X / Alt+F4) quits the app. With a task running it asks first.
/// Quitting runs the run-loop exit handler, which stops the sidecar and the
/// Hub daemon it owns (and the daemon's child processes).
fn handle_close_request(window: &tauri::Window) {
    handle_quit_request(window.app_handle());
}

/// One entry for every way the user asks to quit (window close, tray Quit): the
/// same running-task and background-server dialogs run for all of them.
fn handle_quit_request(app: &tauri::AppHandle) {
    let app = app.clone();
    let guard = app.state::<CloseGuardState>();
    let running = guard.running_sessions.load(AtomicOrdering::Acquire);
    let prompt_open = guard.prompt_open.load(AtomicOrdering::Acquire);
    let servers: Vec<u32> = guard
        .background_servers
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    match close_guard::decide_close_with_servers(running, servers.len(), prompt_open) {
        close_guard::CloseAction::Quit => quit_with_signoff(&app),
        close_guard::CloseAction::Ignore => {}
        close_guard::CloseAction::PromptServers => {
            guard.prompt_open.store(true, AtomicOrdering::Release);
            thread::spawn(move || ask_servers_then_quit(&app, servers));
        }
        close_guard::CloseAction::PromptTaskThenServers => {
            guard.prompt_open.store(true, AtomicOrdering::Release);
            thread::spawn(move || {
                let mut dialog = rfd::MessageDialog::new()
                    .set_title("Rogue Agent")
                    .set_description(close_guard::CLOSE_PROMPT_TEXT)
                    .set_level(rfd::MessageLevel::Warning)
                    .set_buttons(rfd::MessageButtons::YesNo);
                if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    dialog = dialog.set_parent(&window);
                }
                if dialog.show() == rfd::MessageDialogResult::Yes {
                    // Wave 13: the task is confirmed; the servers still get their own question.
                    ask_servers_then_quit(&app, servers);
                } else {
                    app.state::<CloseGuardState>()
                        .prompt_open
                        .store(false, AtomicOrdering::Release);
                }
            });
        }
        close_guard::CloseAction::Prompt => {
            guard.prompt_open.store(true, AtomicOrdering::Release);
            thread::spawn(move || {
                let mut dialog = rfd::MessageDialog::new()
                    .set_title("Rogue Agent")
                    .set_description(close_guard::CLOSE_PROMPT_TEXT)
                    .set_level(rfd::MessageLevel::Warning)
                    .set_buttons(rfd::MessageButtons::YesNo);
                if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    dialog = dialog.set_parent(&window);
                }
                let answer = dialog.show();
                app.state::<CloseGuardState>()
                    .prompt_open
                    .store(false, AtomicOrdering::Release);
                if answer == rfd::MessageDialogResult::Yes {
                    quit_application(&app);
                }
            });
        }
    }
}

/// The stop-or-keep question for background servers. Runs on its own thread
/// (it blocks on the dialog) and clears `prompt_open` when it is answered.
fn ask_servers_then_quit(app: &tauri::AppHandle, servers: Vec<u32>) {
    let mut dialog = rfd::MessageDialog::new()
        .set_title("Rogue Agent")
        .set_description(close_guard::servers_prompt_text(servers.len()))
        .set_level(rfd::MessageLevel::Warning)
        .set_buttons(rfd::MessageButtons::YesNoCancelCustom(
            close_guard::SERVERS_STOP_LABEL.to_string(),
            close_guard::SERVERS_KEEP_LABEL.to_string(),
            close_guard::SERVERS_CANCEL_LABEL.to_string(),
        ));
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        dialog = dialog.set_parent(&window);
    }
    let answer = dialog.show();
    let label = match answer {
        rfd::MessageDialogResult::Custom(label) => label,
        rfd::MessageDialogResult::Yes => "Yes".to_string(),
        rfd::MessageDialogResult::No => "No".to_string(),
        _ => "Cancel".to_string(),
    };
    let guard = app.state::<CloseGuardState>();
    guard.prompt_open.store(false, AtomicOrdering::Release);
    match close_guard::server_quit_choice(&label) {
        close_guard::ServerQuitChoice::StopAndQuit => {
            let recorded = guard
                .server_identity
                .lock()
                .map(|map| map.clone())
                .unwrap_or_default();
            kill_process_trees_verified(&servers, &recorded);
            quit_application(app);
        }
        close_guard::ServerQuitChoice::KeepAndQuit => {
            if let Ok(mut keep) = guard.keep_on_quit.lock() {
                *keep = servers.clone();
            }
            quit_application(app);
        }
        close_guard::ServerQuitChoice::Cancel => {}
    }
}

/// Upper bound on the exit-time `hub stop`, so quitting never hangs on a wedged daemon.
const HUB_STOP_TIMEOUT: Duration = Duration::from_secs(4);

/// Ownership record the sidecar writes next to the Hub discovery file
/// (`sidecar/hub-owner.ts`).
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct HubOwnerMarker {
    owner_pid: u32,
    hub_pid: u32,
}

fn hub_owner_marker_path(data_dir: &Path) -> PathBuf {
    data_dir
        .join("locks")
        .join("hub")
        .join("rogue-hub-owner.json")
}

fn read_hub_owner_marker(path: &Path) -> Option<HubOwnerMarker> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn marker_owned_by(marker: &HubOwnerMarker, sidecar_pid: u32) -> bool {
    marker.owner_pid == sidecar_pid
}

impl Drop for DesktopBackendState {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopBackendReadyLine {
    #[serde(rename = "type")]
    line_type: String,
    endpoint: Option<String>,
    ws_endpoint: Option<String>,
    pid: Option<u64>,
    mode: Option<String>,
}

/// The release binary is a GUI-subsystem app (no console), so on Windows
/// every console-subsystem child (git, cmd, the bundled CLI) would otherwise
/// allocate its own visible console window. Piped stdio does not prevent
/// that; only CREATE_NO_WINDOW does.
#[cfg(windows)]
fn hide_console_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console_window(_command: &mut Command) {}

fn resolve_workspace_root(launch_cwd: &str) -> String {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(launch_cwd)
        .arg("rev-parse")
        .arg("--show-toplevel");
    hide_console_window(&mut command);
    let output = command.output();

    match output {
        Ok(result) if result.status.success() => {
            let value = String::from_utf8_lossy(&result.stdout).trim().to_string();
            if value.is_empty() {
                launch_cwd.to_string()
            } else {
                value
            }
        }
        _ => launch_cwd.to_string(),
    }
}

fn resolve_desktop_backend_script_path(context: &AppContext) -> Option<PathBuf> {
    let launch_cwd = PathBuf::from(&context.launch_cwd);
    let workspace_root = PathBuf::from(&context.workspace_root);
    let candidates = [
        workspace_root
            .join("apps")
            .join("examples")
            .join("desktop-app")
            .join("sidecar")
            .join("index.ts"),
        workspace_root
            .join("upstream")
            .join("apps")
            .join("examples")
            .join("desktop-app")
            .join("sidecar")
            .join("index.ts"),
        launch_cwd.join("sidecar").join("index.ts"),
        launch_cwd
            .parent()
            .map(|parent| parent.join("sidecar").join("index.ts"))
            .unwrap_or_else(|| PathBuf::from("")),
        launch_cwd
            .join("apps")
            .join("examples")
            .join("desktop-app")
            .join("sidecar")
            .join("index.ts"),
    ];
    candidates.into_iter().find(|path| path.exists())
}

/// The bundled Cline CLI (a Tauri `externalBin`). It starts or reuses the
/// shared Hub, runs as the Hub daemon, and is the runtime the packaged
/// desktop backend script executes on, so the app needs no Node or Bun.
fn desktop_cli_binary_names() -> Vec<String> {
    let extension = if cfg!(windows) { ".exe" } else { "" };
    let bundled_name = format!("cline-cli{extension}");
    let target_triple = option_env!("TAURI_ENV_TARGET_TRIPLE").unwrap_or("").trim();
    if target_triple.is_empty() {
        return vec![bundled_name];
    }

    vec![
        bundled_name,
        format!("cline-cli-{target_triple}{extension}"),
    ]
}

fn non_empty_env_path(name: &str) -> Option<PathBuf> {
    non_empty_env(name).map(PathBuf::from)
}

fn desktop_app_bin_dir(context: &AppContext) -> PathBuf {
    let direct = PathBuf::from(&context.workspace_root)
        .join("apps")
        .join("examples")
        .join("desktop-app")
        .join("src-tauri")
        .join("bin");
    if direct.exists() {
        return direct;
    }
    let upstream = PathBuf::from(&context.workspace_root)
        .join("upstream")
        .join("apps")
        .join("examples")
        .join("desktop-app")
        .join("src-tauri")
        .join("bin");
    if upstream.exists() {
        return upstream;
    }
    direct
}

fn resolve_desktop_cli_path(context: &AppContext) -> Option<PathBuf> {
    let current_exe = std::env::current_exe().ok();
    let mut candidates = Vec::new();
    if let Some(path) = non_empty_env_path("CLINE_DESKTOP_CLI_BIN") {
        candidates.push(path);
    }
    for binary_name in desktop_cli_binary_names() {
        if let Some(path) = current_exe
            .as_ref()
            .and_then(|path| path.parent().map(|parent| parent.join(&binary_name)))
        {
            candidates.push(path);
        }
        candidates.push(desktop_app_bin_dir(context).join(&binary_name));
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn desktop_backend_bundle_candidates(resource_dir: &Path) -> Vec<PathBuf> {
    vec![resource_dir
        .join("bin")
        .join("desktop-backend")
        .join("index.js")]
}

fn resolve_desktop_backend_bundle_path(context: &AppContext) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(path) = non_empty_env_path("CLINE_DESKTOP_BACKEND_BUNDLE") {
        candidates.push(path);
    }
    candidates.extend(desktop_backend_bundle_candidates(&context.resource_dir));
    candidates.push(
        desktop_app_bin_dir(context)
            .join("desktop-backend")
            .join("index.js"),
    );
    candidates.into_iter().find(|path| path.is_file())
}

fn spawn_desktop_backend_process(context: &AppContext) -> Result<Child, String> {
    let cli_path = resolve_desktop_cli_path(context);
    let script_path = if cfg!(debug_assertions) {
        resolve_desktop_backend_script_path(context)
    } else {
        None
    };
    let mut command = if let Some(script_path) = script_path {
        let mut command = Command::new("bun");
        command
            .arg("run")
            .arg(script_path.to_string_lossy().to_string())
            .current_dir(&context.workspace_root)
            .env("CLINE_DESKTOP_WORKSPACE_ROOT", &context.workspace_root);
        command
    } else if let (Some(cli_path), Some(bundle_path)) = (
        cli_path.as_ref(),
        resolve_desktop_backend_bundle_path(context),
    ) {
        let mut command = Command::new(cli_path);
        // Under BUN_BE_BUN the CLI's baked-in --use-system-ca does not apply,
        // so pass it again or the backend only trusts Bun's bundled roots.
        command
            .arg("run")
            .arg("--use-system-ca")
            .arg("--no-env-file")
            .arg(&bundle_path);
        // Run from the bundle's own directory so the runtime cannot pick up
        // a workspace .env or bunfig.toml; the backend moves to the
        // workspace root itself (CLINE_DESKTOP_WORKSPACE_ROOT).
        if let Some(bundle_dir) = bundle_path.parent() {
            command.current_dir(bundle_dir);
        }
        command
            .env("BUN_BE_BUN", "1")
            .env("CLINE_DESKTOP_WORKSPACE_ROOT", &context.workspace_root)
            .env(
                "CLINE_REMOTE_HELPER_DIRECTORY",
                context.resource_dir.join("bin").join("remote-helpers"),
            );
        command
    } else {
        return Err(format!(
            "desktop backend not found: needs the bundled Cline CLI ({}) and backend bundle. checked under workspace_root={} and launch_cwd={}",
            if cli_path.is_some() { "found" } else { "missing" },
            context.workspace_root,
            context.launch_cwd
        ));
    };

    if let Some(cli_path) = cli_path.as_ref() {
        command.env("CLINE_DESKTOP_CLI_PATH", cli_path);
    }
    // Build 25: the command runner ends a cancelled command's process tree with
    // this helper; taskkill needs 1-8 s on some machines before it acts.
    let killtree = context
        .resource_dir
        .join("bin")
        .join("killtree")
        .join("rogue-killtree.exe");
    if killtree.is_file() {
        command.env("ROGUE_KILLTREE_EXE", &killtree);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console_window(&mut command);
    command
        .spawn()
        .map_err(|e| format!("failed to start desktop backend: {e}"))
}

fn ensure_desktop_backend_started(
    state: &Arc<DesktopBackendState>,
    context: &AppContext,
) -> Result<(), String> {
    if let Ok(mut cli_guard) = state.hub_cli.lock() {
        *cli_guard = resolve_desktop_cli_path(context);
    }
    ensure_desktop_backend_started_with(state, || spawn_desktop_backend_process(context))
}

fn ensure_desktop_backend_started_with(
    state: &Arc<DesktopBackendState>,
    spawn_backend: impl FnOnce() -> Result<Child, String>,
) -> Result<(), String> {
    if state.is_shutting_down() {
        return Ok(());
    }

    // Hold the process lock for the entire check-and-spawn so concurrent
    // callers (setup, the health-check loop, endpoint fetches from the
    // webview) serialize: the second caller blocks here, then sees the live
    // child and returns instead of spawning a duplicate.
    let process_guard = state
        .process
        .lock()
        .map_err(|_| "failed to lock desktop backend process state")?;
    ensure_desktop_backend_started_locked(state, process_guard, spawn_backend)
}

/// The check-and-spawn that runs under the process lock. Split from the lock
/// acquisition so a test can establish "shutdown began after the unlocked
/// check but before the lock was taken" deterministically.
fn ensure_desktop_backend_started_locked(
    state: &Arc<DesktopBackendState>,
    mut process_guard: MutexGuard<'_, Option<Child>>,
    spawn_backend: impl FnOnce() -> Result<Child, String>,
) -> Result<(), String> {
    // stop() marks shutdown before taking this same process lock. Recheck
    // under the lock so a queued startup cannot spawn after shutdown.
    if state.is_shutting_down() {
        return Ok(());
    }
    if let Some(existing) = process_guard.as_mut() {
        match existing.try_wait() {
            // A live child owns startup even while its endpoint is still
            // pending (login-shell PATH resolution plus session-manager init
            // take a few seconds). Spawning again here would orphan it and
            // race on the port.
            Ok(None) => return Ok(()),
            Ok(Some(_)) | Err(_) => {
                *process_guard = None;
                if let Ok(mut endpoint_guard) = state.ws_endpoint.lock() {
                    *endpoint_guard = None;
                }
            }
        }
    }

    let mut child = spawn_backend()?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "failed to capture desktop backend stdout".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "failed to capture desktop backend stderr".to_string())?;

    let child_pid = child.id();
    #[cfg(windows)]
    if let Ok(mut job_guard) = state.child_job.lock() {
        if job_guard.is_none() {
            *job_guard = win32_proc::WindowsJobGuard::new();
        }
        if let Some(job) = job_guard.as_ref() {
            let _ = job.assign_pid(child_pid);
        }
    }
    let state_for_stdout = state.clone();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        loop {
            line.clear();
            let Ok(bytes) = reader.read_line(&mut line) else {
                break;
            };
            if bytes == 0 {
                break;
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(parsed) = serde_json::from_str::<DesktopBackendReadyLine>(trimmed) {
                if parsed.line_type == "ready" {
                    if let Some(endpoint) = parsed.ws_endpoint.or(parsed.endpoint) {
                        if let Ok(mut endpoint_guard) = state_for_stdout.ws_endpoint.lock() {
                            *endpoint_guard = Some(endpoint);
                        }
                    }
                    continue;
                }
            }
            eprintln!("[desktop-backend] {trimmed}");
        }
        // Only clear the endpoint if this thread's child is still the one
        // being tracked — a late EOF from a replaced child must not wipe the
        // endpoint its successor already published.
        let owns_tracked_child = state_for_stdout
            .process
            .lock()
            .ok()
            .map(|guard| guard.as_ref().map(|child| child.id()) == Some(child_pid))
            .unwrap_or(false);
        if owns_tracked_child {
            if let Ok(mut endpoint_guard) = state_for_stdout.ws_endpoint.lock() {
                *endpoint_guard = None;
            }
        }
    });

    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines() {
            match line {
                Ok(text) if !text.trim().is_empty() => {
                    app_log!("[desktop-backend:err] {}", text.trim());
                }
                _ => {}
            }
        }
    });

    *process_guard = Some(child);
    Ok(())
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Mirrors `resolveMcpSettingsPath()` in `@cline/shared/storage` (the resolver
/// the sidecar and the hub runtime use): explicit path override, then the data
/// dir override, then the cline dir override, then `~/.cline/data`. Keeping the
/// same precedence here means the "Open MCP settings" window action opens the
/// exact file the runtime reads (cline/cline#14152).
fn resolve_mcp_settings_path() -> Result<PathBuf, String> {
    if let Some(explicit) = non_empty_env("CLINE_MCP_SETTINGS_PATH") {
        return Ok(PathBuf::from(explicit));
    }
    let data_dir = resolve_data_dir_checked()?;
    Ok(data_dir.join("settings").join("cline_mcp_settings.json"))
}

fn resolve_data_dir_checked() -> Result<PathBuf, String> {
    Ok(if let Some(data_dir) = non_empty_env("CLINE_DATA_DIR") {
        PathBuf::from(data_dir)
    } else if let Some(cline_dir) = non_empty_env("CLINE_DIR") {
        PathBuf::from(cline_dir).join("data")
    } else if let Some(rogue_home) = non_empty_env("ROGUE_AGENT_HOME") {
        PathBuf::from(rogue_home).join("cline").join("data")
    } else if let Some(local_app_data) = non_empty_env("LOCALAPPDATA") {
        PathBuf::from(local_app_data)
            .join("RogueAgent")
            .join("cline")
            .join("data")
    } else {
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .map_err(|_| "neither HOME nor USERPROFILE is set".to_string())?;
        PathBuf::from(home)
            .join(".independent-agent")
            .join("cline")
            .join("data")
    })
}

fn resolve_data_dir() -> Option<PathBuf> {
    resolve_data_dir_checked().ok()
}

/// Wave 27: what to run to open a path on Windows. The path is one argument to
/// explorer.exe, so a name containing `&` is never read as a second command
/// (the old `cmd /C start` did).
#[cfg(windows)]
fn windows_open_command(
    system_root: Option<&std::ffi::OsStr>,
    path: &Path,
) -> (PathBuf, Vec<std::ffi::OsString>) {
    (
        system_path(system_root, "explorer.exe"),
        vec![path.as_os_str().to_os_string()],
    )
}

fn open_path_with_default_app(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("open")
            .arg(path)
            .status()
            .map_err(|e| format!("failed to open path: {e}"))?;
        if status.success() {
            return Ok(());
        }
        return Err(format!("open command exited with status {status}"));
    }

    #[cfg(target_os = "windows")]
    {
        let system_root = std::env::var_os("SystemRoot");
        let (program, args) = windows_open_command(system_root.as_deref(), path);
        let mut command = Command::new(program);
        command.args(args);
        hide_console_window(&mut command);
        // explorer.exe reports exit code 1 even when it opened the path, so the
        // exit status says nothing; only a failure to start it is an error.
        let mut child = command
            .spawn()
            .map_err(|e| format!("failed to open path: {e}"))?;
        thread::spawn(move || {
            let _ = child.wait();
        });
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let status = Command::new("xdg-open")
            .arg(path)
            .status()
            .map_err(|e| format!("failed to open path: {e}"))?;
        if status.success() {
            return Ok(());
        }
        return Err(format!("xdg-open command exited with status {status}"));
    }

    #[allow(unreachable_code)]
    Err("opening files is not supported on this platform".to_string())
}

/// How long one `get_desktop_backend_endpoint` call waits for the sidecar's
/// ready line. Sidecar startup includes login-shell PATH resolution (bounded
/// at ~7.5s worst case, see sdk/packages/core/src/remote/shell-path.ts) plus session-manager init,
/// and a first spawn that dies (e.g. no compatible hub runtime yet, see
/// cline/cline#14129) is respawned inside the wait — the window must cover a
/// failed first start plus a full second startup. The wait returns as soon as
/// the ready line arrives, so only failure waits long, and the webview keeps
/// re-requesting the endpoint after a failure anyway.
const ENDPOINT_WAIT_TIMEOUT: Duration = Duration::from_secs(30);
const ENDPOINT_WAIT_POLL_INTERVAL: Duration = Duration::from_millis(100);
/// Minimum spacing between respawn attempts inside one endpoint wait, so a
/// crash-looping sidecar is not relaunched on every poll tick.
const ENDPOINT_RESPAWN_BACKOFF: Duration = Duration::from_secs(2);

/// Wait until the tracked sidecar publishes its WebSocket endpoint.
///
/// A live child owns startup — this only waits on it. A child that dies
/// before publishing is respawned here (paced by `respawn_backoff`) instead
/// of failing the wait: recovery used to be left to the 5s health-check loop
/// plus a webview retry, which made the first sign-in fail whenever the
/// sidecar's first spawn lost a startup race (cline/cline#14201, #14129).
/// Runs on the blocking pool; `respawn` may take the process lock and spawn.
fn wait_for_desktop_backend_endpoint(
    state: &Arc<DesktopBackendState>,
    total_wait: Duration,
    poll_interval: Duration,
    respawn_backoff: Duration,
    mut respawn: impl FnMut() -> Result<(), String>,
) -> Result<String, String> {
    let deadline = Instant::now() + total_wait;
    let mut last_respawn: Option<Instant> = None;
    loop {
        if state.is_shutting_down() {
            return Err("desktop backend is shutting down".to_string());
        }
        if let Some(endpoint) = state
            .ws_endpoint
            .lock()
            .ok()
            .and_then(|value| value.as_ref().cloned())
            .filter(|value| !value.trim().is_empty())
        {
            return Ok(endpoint);
        }
        let child_exited = state
            .process
            .lock()
            .ok()
            .map(|mut guard| match guard.as_mut() {
                Some(child) => !matches!(child.try_wait(), Ok(None)),
                None => true,
            })
            .unwrap_or(false);
        if child_exited
            && last_respawn
                .map(|at| at.elapsed() >= respawn_backoff)
                .unwrap_or(true)
        {
            last_respawn = Some(Instant::now());
            // A spawn error (bundled CLI or backend missing) is permanent for this
            // wait; report it instead of burning the rest of the window.
            respawn()?;
        }
        if Instant::now() >= deadline {
            return Err("desktop backend endpoint not ready".to_string());
        }
        thread::sleep(poll_interval);
    }
}

#[tauri::command]
async fn get_desktop_backend_endpoint(
    backend_state: State<'_, Arc<DesktopBackendState>>,
    context: State<'_, AppContext>,
) -> Result<String, String> {
    let backend_state = backend_state.inner().clone();
    let context = context.inner().clone();
    // The whole wait runs on the blocking pool: it sleeps, takes the process
    // lock, and may spawn a replacement sidecar, and Tauri's async runtime
    // (window events, other commands) must stay responsive meanwhile.
    tauri::async_runtime::spawn_blocking(move || {
        ensure_desktop_backend_started(&backend_state, &context)?;
        wait_for_desktop_backend_endpoint(
            &backend_state,
            ENDPOINT_WAIT_TIMEOUT,
            ENDPOINT_WAIT_POLL_INTERVAL,
            ENDPOINT_RESPAWN_BACKOFF,
            || ensure_desktop_backend_started(&backend_state, &context),
        )
    })
    .await
    .map_err(|error| format!("desktop backend startup task failed: {error}"))?
}

#[tauri::command]
async fn pick_workspace_directory(
    app: tauri::AppHandle,
    initial_path: Option<String>,
) -> Option<String> {
    let initial_path = initial_path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let (tx, rx) = tokio::sync::oneshot::channel();
    // Same shape as tauri-plugin-dialog: the dialog is created on the main
    // thread (native dialogs must be) and this async command awaits the
    // result off it.
    let _ = app.run_on_main_thread(move || {
        // GTK: rfd drives the dialog through the GLib main loop that Tauri
        // already owns, so it must be created here and awaited on another
        // thread; a blocking pick_folder() on the main thread deadlocks.
        #[cfg(target_os = "linux")]
        {
            let mut dialog = rfd::AsyncFileDialog::new();
            if let Some(path) = initial_path {
                dialog = dialog.set_directory(path);
            }
            let picked = dialog.pick_folder();
            std::thread::spawn(move || {
                let picked = tauri::async_runtime::block_on(picked);
                let _ = tx.send(picked.map(|handle| handle.path().to_string_lossy().to_string()));
            });
        }
        // macOS and Windows: the blocking dialog runs its own nested event
        // loop on the main thread, as before.
        #[cfg(not(target_os = "linux"))]
        {
            let mut dialog = rfd::FileDialog::new();
            if let Some(path) = initial_path {
                dialog = dialog.set_directory(path);
            }
            let _ = tx.send(
                dialog
                    .pick_folder()
                    .map(|path| path.to_string_lossy().to_string()),
            );
        }
    });
    rx.await.ok().flatten()
}

#[tauri::command]
fn get_update_status(update_state: State<'_, Arc<UpdateState>>) -> UpdateStatus {
    update_state.snapshot()
}

#[tauri::command]
fn restart_to_apply_update(app: tauri::AppHandle) {
    apply_staged_update(&app);
}

fn apply_staged_update(app: &tauri::AppHandle) {
    let backend_state = app.state::<Arc<DesktopBackendState>>();
    let update_state = app.state::<Arc<UpdateState>>();
    // Neither restart() nor install() returns, so the run-loop Exit handler
    // does not get a chance to stop the sidecar; shut it down explicitly
    // first. On Windows this also releases the bundled CLI's file lock,
    // which the NSIS installer needs in order to replace it.
    backend_state.stop();
    // Windows and Linux: install the bytes staged by the background cycle.
    // On Windows install() launches the NSIS installer (which relaunches the
    // app when done) and exits this process, so it only returns on failure.
    // On Linux it installs the deb/rpm through pkexec and returns, and the
    // restart below launches the new version. Either way a failure (or a
    // dismissed password prompt) falls through to a plain restart of the
    // current version.
    #[cfg(not(target_os = "macos"))]
    if let Some((update, bytes)) = update_state
        .pending_install
        .lock()
        .ok()
        .and_then(|mut pending| pending.take())
    {
        if let Err(error) = update.install(bytes) {
            app_log!("[updater] failed to install the update: {error}");
        }
    }
    #[cfg(target_os = "macos")]
    let _ = update_state;
    app.restart();
}

/// Relaunch the current version of the app. Used after the sidecar replaces
/// the shared Cline Hub under the running app (the "Cline Hub update
/// required" flow): a fresh launch attaches everything to the new Hub instead
/// of trying to migrate live connections. restart() never returns, so the
/// run-loop Exit handler cannot stop the sidecar; do it explicitly first.
#[tauri::command]
fn relaunch_app(app: tauri::AppHandle, backend_state: State<'_, Arc<DesktopBackendState>>) {
    backend_state.stop();
    app.restart();
}

/// Quit the app. Used by the "Cline Hub update required" flow when the user
/// chooses to keep the older running Hub (and its live sessions) and update
/// later. The run-loop Exit handler stops the sidecar.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    quit_application(&app);
}

/// Run one updater check/download/stage cycle immediately instead of waiting
/// for the next background interval, and report the resulting status. Used by
/// flows that need an update staged right now (e.g. the "Cline Hub was
/// updated" prompt), where restarting without a staged update would just
/// relaunch the same version.
#[tauri::command]
async fn check_for_update_now(
    app: tauri::AppHandle,
    update_state: State<'_, Arc<UpdateState>>,
) -> Result<UpdateStatus, String> {
    check_and_install_update(&app, update_state.inner()).await;
    Ok(update_state.snapshot())
}

/// "Check for Updates..." menu item (tray and, on macOS, application menu).
/// With an update already staged the item reads "Restart to Update" and does
/// exactly that; otherwise the webview runs the check so it can report the
/// outcome (up to date / update ready / failed) in its own UI.
fn handle_check_for_updates_menu(app: &tauri::AppHandle) {
    if app.state::<Arc<UpdateState>>().ready_version().is_some() {
        apply_staged_update(app);
    } else {
        queue_desktop_action(app, DesktopAction::CheckForUpdates);
    }
}

/// Icon ids accepted by `set_app_icon`; kept in sync with APP_ICONS in
/// webview/lib/app-icon.ts. Every id has a matching bundled resource at
/// icons/app/<id>.png, plus a macOS variant at icons/app/macos/<id>.png with
/// the transparent margin the Dock expects (artwork fills ~80% of the canvas).
const APP_ICONS: [&str; 4] = ["operative", "alias", "midnight", "chip"];

#[cfg(target_os = "macos")]
const APP_ICON_RESOURCE_DIR: &str = "icons/app/macos";
#[cfg(target_os = "windows")]
const APP_ICON_RESOURCE_DIR: &str = "icons/app";

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn resolve_app_icon(app: &tauri::AppHandle, icon: &str) -> Result<PathBuf, String> {
    let icon_path = app
        .path()
        .resolve(
            format!("{APP_ICON_RESOURCE_DIR}/{icon}.png"),
            tauri::path::BaseDirectory::Resource,
        )
        .map_err(|e| format!("failed resolving app icon resource: {e}"))?;
    if !icon_path.exists() {
        return Err(format!(
            "app icon resource missing: {}",
            icon_path.display()
        ));
    }
    Ok(icon_path)
}

#[tauri::command]
async fn set_app_icon(app: tauri::AppHandle, icon: String) -> Result<bool, String> {
    if !APP_ICONS.contains(&icon.as_str()) {
        return Err(format!("unknown app icon: {icon}"));
    }
    #[cfg(target_os = "macos")]
    {
        // Every choice uses a resource because AppKit does not support restoring
        // the bundled icon by passing a nil application icon.
        let icon_path = resolve_app_icon(&app, &icon)?;
        let (result_tx, result_rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            use objc2::{AllocAnyThread, MainThreadMarker};
            use objc2_app_kit::{NSApplication, NSImage};
            use objc2_foundation::NSString;

            let result: Result<(), String> = (|| {
                let mtm = MainThreadMarker::new()
                    .ok_or_else(|| "app icon update did not run on the main thread".to_string())?;
                let ns_app = NSApplication::sharedApplication(mtm);
                let image = NSImage::initWithContentsOfFile(
                    NSImage::alloc(),
                    &NSString::from_str(&icon_path.to_string_lossy()),
                )
                .ok_or_else(|| format!("failed loading app icon image: {}", icon_path.display()))?;
                // SAFETY: called on the main thread with a valid, non-nil image.
                unsafe { ns_app.setApplicationIconImage(Some(&image)) };
                Ok(())
            })();
            let _ = result_tx.send(result);
        })
        .map_err(|e| format!("failed switching app icon: {e}"))?;
        result_rx
            .await
            .map_err(|_| "app icon update ended before AppKit completed".to_string())??;
        Ok(true)
    }
    #[cfg(target_os = "windows")]
    {
        let icon_path = resolve_app_icon(&app, &icon)?;
        let image = tauri::image::Image::from_path(&icon_path)
            .map_err(|e| format!("failed loading app icon image: {e}"))?;
        let window = app
            .get_webview_window(MAIN_WINDOW_LABEL)
            .ok_or_else(|| "main window is unavailable".to_string())?;
        window
            .set_icon(image)
            .map_err(|e| format!("failed switching taskbar icon: {e}"))?;
        Ok(true)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        Ok(false)
    }
}

#[tauri::command]
fn open_mcp_settings_file() -> Result<String, String> {
    let settings_path = resolve_mcp_settings_path()?;
    if !settings_path.exists() {
        if let Some(parent) = settings_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("failed creating MCP settings directory: {e}"))?;
        }
        let initial = serde_json::json!({
            "mcpServers": {}
        });
        let mut body = serde_json::to_vec_pretty(&initial)
            .map_err(|e| format!("failed encoding MCP settings: {e}"))?;
        body.push(b'\n');
        fs::write(&settings_path, body)
            .map_err(|e| format!("failed writing MCP settings file: {e}"))?;
    }
    open_path_with_default_app(&settings_path)?;
    Ok(settings_path.to_string_lossy().to_string())
}

/// The main window starts hidden on the dark background (tauri.conf.json) so
/// there is no white flash. The page calls this after its first painted frame.
#[tauri::command]
fn window_ready(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if !window.is_visible().unwrap_or(false) {
            show_main_window(&app);
        }
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// The inner size a too-large window should shrink to, or `None` when it
/// already fits. All values are logical pixels; `chrome` is the size the OS
/// decorations add around the webview (outer minus inner).
fn clamped_inner_window_size(
    inner: (f64, f64),
    work_area: (f64, f64),
    chrome: (f64, f64),
) -> Option<(f64, f64)> {
    let max_width = work_area.0 - chrome.0.max(0.0);
    let max_height = work_area.1 - chrome.1.max(0.0);
    if max_width <= 0.0 || max_height <= 0.0 {
        // A zero or nonsense work area (headless monitor enumeration quirks)
        // must never collapse the window.
        return None;
    }
    let clamped = (inner.0.min(max_width), inner.1.min(max_height));
    if clamped.0 < inner.0 || clamped.1 < inner.1 {
        Some(clamped)
    } else {
        None
    }
}

/// The configured window is 1500x980 logical pixels. On small or DPI-scaled
/// displays — a 1920x1080 laptop at 150% has only a 1280x720 logical desktop —
/// it opened larger than the screen, leaving the bottom and side of the UI
/// (the settings and account controls among them) off-screen and unreachable
/// (cline/cline#14270). Shrink an oversized window to the monitor's work area
/// (which excludes the taskbar/dock) and re-center it.
fn clamp_main_window_to_work_area(window: &tauri::WebviewWindow) {
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let scale = monitor.scale_factor();
    let work_area = monitor.work_area().size.to_logical::<f64>(scale);
    let (Ok(outer), Ok(inner)) = (window.outer_size(), window.inner_size()) else {
        return;
    };
    let outer = outer.to_logical::<f64>(scale);
    let inner = inner.to_logical::<f64>(scale);
    let Some((width, height)) = clamped_inner_window_size(
        (inner.width, inner.height),
        (work_area.width, work_area.height),
        (outer.width - inner.width, outer.height - inner.height),
    ) else {
        return;
    };
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    let _ = window.center();
}

fn queue_desktop_action(app: &tauri::AppHandle, action: DesktopAction) {
    show_main_window(app);
    app.state::<DesktopActionState>().enqueue(action);
    if let Err(error) = app.emit_to(MAIN_WINDOW_LABEL, DESKTOP_ACTION_PENDING_EVENT, ()) {
        // The action remains queued and will be picked up by the webview's
        // initial drain after its event listener is registered.
        app_log!("[desktop] failed to signal pending action: {error}");
    }
}

const NOTIFICATION_APPROVE_ACTION: &str = "approve-tool";

fn notification_response_opens_session(response: &notify_rust::NotificationResponse) -> bool {
    match response {
        notify_rust::NotificationResponse::Default => true,
        notify_rust::NotificationResponse::Action(id) => id != NOTIFICATION_APPROVE_ACTION,
        _ => false,
    }
}

fn notification_response_approves(response: &notify_rust::NotificationResponse) -> bool {
    matches!(
        response,
        notify_rust::NotificationResponse::Action(id) if id == NOTIFICATION_APPROVE_ACTION
    )
}

#[tauri::command]
fn show_session_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
    session_id: String,
    sound: Option<String>,
    approval_request_id: Option<String>,
    environment_id: Option<String>,
) -> Result<(), String> {
    let title = title.trim();
    let body = body.trim();
    let session_id = session_id.trim();
    if title.is_empty() || body.is_empty() || session_id.is_empty() {
        return Err("notification title, body, and session ID are required".to_string());
    }

    let mut notification = notify_rust::Notification::new();
    notification
        .summary(title)
        .body(body)
        .auto_icon()
        .action("open-session", "Open");
    let approval = approval_request_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| (id.to_string(), environment_id.clone().unwrap_or_default()));
    if approval.is_some() {
        notification.action(NOTIFICATION_APPROVE_ACTION, "Approve");
    }
    if let Some(sound) = sound
        .as_deref()
        .map(str::trim)
        .filter(|sound| !sound.is_empty())
    {
        notification.sound_name(sound);
    }

    #[cfg(target_os = "windows")]
    {
        use std::path::MAIN_SEPARATOR as SEP;

        let executable = tauri::utils::platform::current_exe()
            .map_err(|error| format!("failed resolving the app executable: {error}"))?;
        let executable_directory = executable
            .parent()
            .ok_or_else(|| "the app executable has no parent directory".to_string())?
            .display()
            .to_string();
        if !(executable_directory.ends_with(format!("{SEP}target{SEP}debug").as_str())
            || executable_directory.ends_with(format!("{SEP}target{SEP}release").as_str()))
        {
            notification.app_id(&app.config().identifier);
        }
    }

    #[cfg(target_os = "macos")]
    macos_notification::configure(&app)?;

    // The Tauri plugin provides permission and platform registration, but its
    // desktop send command drops the native response handle. Retain that handle
    // here so activating the banner can deep-route to the originating session.
    let handle = notification
        .show()
        .map_err(|error| format!("failed showing notification: {error}"))?;
    let app_handle = app.clone();
    let session_id = session_id.to_string();
    thread::spawn(move || {
        if let Err(error) =
            handle.wait_for_response(move |response: &notify_rust::NotificationResponse| {
                if notification_response_approves(response) {
                    if let Some((request_id, environment_id)) = approval.clone() {
                        queue_desktop_action(
                            &app_handle,
                            DesktopAction::ApproveTool {
                                session_id: session_id.clone(),
                                request_id,
                                environment_id,
                            },
                        );
                    }
                } else if notification_response_opens_session(response) {
                    queue_desktop_action(&app_handle, DesktopAction::OpenSession { session_id });
                }
            })
        {
            app_log!("[notification] failed waiting for a notification response: {error}");
        }
    });

    Ok(())
}

#[cfg(target_os = "macos")]
fn application_menu_action(menu_id: &str) -> Option<DesktopAction> {
    match menu_id {
        EXPORT_DIAGNOSTICS_MENU_ID => Some(DesktopAction::ExportDiagnostics),
        VIEW_ZOOM_IN_MENU_ID => Some(DesktopAction::ZoomIn),
        VIEW_ZOOM_OUT_MENU_ID => Some(DesktopAction::ZoomOut),
        VIEW_ZOOM_RESET_MENU_ID => Some(DesktopAction::ZoomReset),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn setup_application_menu(
    app: &tauri::App,
    check_for_updates: Option<&MenuItem<tauri::Wry>>,
) -> tauri::Result<()> {
    let menu = Menu::default(app.handle())?;
    // Menu::default puts the application submenu first, with "About" as its
    // first item; "Check for Updates..." conventionally sits right below it.
    if let (Some(check_for_updates), Some(MenuItemKind::Submenu(app_menu))) =
        (check_for_updates, menu.items()?.first())
    {
        app_menu.insert_items(&[check_for_updates], 1)?;
    }
    let zoom_in = MenuItem::with_id(app, VIEW_ZOOM_IN_MENU_ID, "Zoom In", true, None::<&str>)?;
    let zoom_out = MenuItem::with_id(
        app,
        VIEW_ZOOM_OUT_MENU_ID,
        "Zoom Out",
        true,
        Some("CmdOrCtrl+-"),
    )?;
    let zoom_reset = MenuItem::with_id(
        app,
        VIEW_ZOOM_RESET_MENU_ID,
        "Actual Size",
        true,
        Some("CmdOrCtrl+0"),
    )?;
    let separator = PredefinedMenuItem::separator(app)?;

    let export_diagnostics = MenuItem::with_id(
        app,
        EXPORT_DIAGNOSTICS_MENU_ID,
        "Export Diagnostics…",
        true,
        None::<&str>,
    )?;
    let mut help_menu = None;
    let mut view_menu = None;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(submenu) = item {
            match submenu.text()?.as_str() {
                "View" => view_menu = Some(submenu),
                "Help" => help_menu = Some(submenu),
                _ => {}
            }
        }
    }

    if let Some(view_menu) = view_menu {
        view_menu.prepend_items(&[&zoom_in, &zoom_out, &zoom_reset, &separator])?;
    } else {
        let view_menu =
            Submenu::with_items(app, "View", true, &[&zoom_in, &zoom_out, &zoom_reset])?;
        menu.append(&view_menu)?;
    }

    if let Some(help_menu) = help_menu {
        help_menu.append(&export_diagnostics)?;
    } else {
        menu.append(&Submenu::with_items(
            app,
            "Help",
            true,
            &[&export_diagnostics],
        )?)?;
    }

    app.set_menu(menu)?;
    set_macos_menu_key_equivalent("View", "Zoom In", "+")?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == CHECK_FOR_UPDATES_MENU_ID {
            handle_check_for_updates_menu(app);
        } else if let Some(action) = application_menu_action(event.id().as_ref()) {
            queue_desktop_action(app, action);
        }
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn set_macos_menu_key_equivalent(
    menu_title: &str,
    item_title: &str,
    key_equivalent: &str,
) -> tauri::Result<()> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSEventModifierFlags};
    use objc2_foundation::NSString;

    let missing = |description: &str| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("native menu item not found: {description}"),
        )
    };
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| std::io::Error::other("native menu setup must run on the main thread"))?;
    let app = NSApplication::sharedApplication(mtm);
    let main_menu = app.mainMenu().ok_or_else(|| missing("main menu"))?;
    let menu_item = main_menu
        .itemWithTitle(&NSString::from_str(menu_title))
        .ok_or_else(|| missing(menu_title))?;
    let submenu = menu_item
        .submenu()
        .ok_or_else(|| missing(&format!("{menu_title} submenu")))?;
    let item = submenu
        .itemWithTitle(&NSString::from_str(item_title))
        .ok_or_else(|| missing(item_title))?;

    // Tauri 2.11's accelerator parser cannot represent the `+` character.
    // Set the AppKit key equivalent directly so the menu displays and handles ⌘+.
    item.setKeyEquivalent(&NSString::from_str(key_equivalent));
    item.setKeyEquivalentModifierMask(NSEventModifierFlags::Command);
    Ok(())
}

fn setup_tray_icon(
    app: &tauri::App,
    check_for_updates: Option<MenuItem<tauri::Wry>>,
) -> tauri::Result<()> {
    let status = MenuItem::new(app, "Status: Healthy", false, None::<&str>)?;
    let running_sessions = MenuItem::new(app, running_sessions_text(0), false, None::<&str>)?;
    let mut menu = MenuBuilder::new(app)
        .text(
            TRAY_OPEN_MENU_ID,
            // package_info().name is the configured productName, so beta
            // builds ("Cline Beta") identify themselves in the tray too.
            format!(
                "{} v{}",
                app.package_info().name,
                app.package_info().version
            ),
        )
        .item(&status);
    if let Some(item) = &check_for_updates {
        menu = menu.item(item);
    }
    let menu = menu
        .separator()
        .text(TRAY_NEW_SESSION_MENU_ID, "New Session")
        .item(&running_sessions)
        .separator()
        .text(TRAY_SETTINGS_MENU_ID, "Settings")
        .separator()
        .text(TRAY_QUIT_MENU_ID, "Quit")
        .build()?;

    // This is the same glyph used by webview/components/cline-logo.tsx,
    // rasterized without a background. Template mode lets macOS tint it for
    // the current menu-bar appearance.
    #[cfg(target_os = "macos")]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray/cline-template.png"))?;
    // Rogue Agent: the blue R tile (brand/mascot/icons/tray-r1) carries its own
    // tile, so one set reads on dark and light taskbars. A status badge shows
    // running (blue dot), approval (blue ring) or error (orange dot); see
    // set_tray_status.
    #[cfg(not(target_os = "macos"))]
    let icon = tauri::image::Image::from_bytes(tray_frame(&TRAY_IDLE_FRAMES, tray_icon_px(app.handle())))?;

    let tray = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(tray_tooltip_text(app.package_info().name.as_str(), 0, 0));
    #[cfg(target_os = "macos")]
    let tray = tray.icon_as_template(true);

    tray.on_menu_event(|app, event| match event.id().as_ref() {
        TRAY_OPEN_MENU_ID => show_main_window(app),
        TRAY_NEW_SESSION_MENU_ID => queue_desktop_action(app, DesktopAction::NewSession),
        TRAY_SETTINGS_MENU_ID => queue_desktop_action(app, DesktopAction::OpenSettings),
        CHECK_FOR_UPDATES_MENU_ID => handle_check_for_updates_menu(app),
        TRAY_QUIT_MENU_ID => handle_quit_request(app),
        _ => {}
    })
    .on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            let app = tray.app_handle();
            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                let visible = window.is_visible().unwrap_or(false);
                let minimized = window.is_minimized().unwrap_or(false);
                if visible && !minimized {
                    let _ = window.hide();
                } else {
                    show_main_window(app);
                }
            }
        }
    })
    .build(app)?;
    app.manage(TrayMenuState {
        status,
        hub_healthy: Mutex::new(true),
        running_sessions,
        check_for_updates,
    });
    Ok(())
}

#[tauri::command]
fn drain_desktop_actions(action_state: State<'_, DesktopActionState>) -> Vec<DesktopAction> {
    action_state.drain()
}

#[tauri::command]
fn set_tray_status(
    app: tauri::AppHandle,
    tray_menu: State<'_, TrayMenuState>,
    update_state: State<'_, Arc<UpdateState>>,
    close_guard: State<'_, CloseGuardState>,
    hub_healthy: bool,
    running_sessions: u32,
    pending_approvals: Option<u32>,
) -> Result<(), String> {
    close_guard
        .running_sessions
        .store(running_sessions, AtomicOrdering::Release);
    if let Ok(mut healthy) = tray_menu.hub_healthy.lock() {
        *healthy = hub_healthy;
    }
    tray_menu
        .status
        .set_text(tray_status_text(&update_state.snapshot(), hub_healthy))
        .map_err(|error| format!("failed updating tray status: {error}"))?;
    tray_menu
        .running_sessions
        .set_text(running_sessions_text(running_sessions))
        .map_err(|error| format!("failed updating tray session count: {error}"))?;
    if let Some(tray) = app.tray_by_id(TRAY_ICON_ID) {
        tray.set_tooltip(Some(tray_tooltip_text(
            app.package_info().name.as_str(),
            running_sessions,
            pending_approvals.unwrap_or(0),
        )))
        .map_err(|error| format!("failed updating tray tooltip: {error}"))?;
        tray.set_title(tray_badge_text(running_sessions))
            .map_err(|error| format!("failed updating tray badge: {error}"))?;
        #[cfg(not(target_os = "macos"))]
        {
            // Same priority as the mascot: error > approval > running > idle.
            let frames = if !hub_healthy {
                &TRAY_ERROR_FRAMES
            } else if pending_approvals.unwrap_or(0) > 0 {
                &TRAY_APPROVAL_FRAMES
            } else if running_sessions > 0 {
                &TRAY_AWAY_FRAMES
            } else {
                &TRAY_IDLE_FRAMES
            };
            let bytes = tray_frame(frames, tray_icon_px(&app));
            if let Ok(icon) = tauri::image::Image::from_bytes(bytes) {
                tray.set_icon(Some(icon))
                    .map_err(|error| format!("failed updating tray icon: {error}"))?;
            }
        }
    }
    Ok(())
}

/// Rogue Agent product change: keep all Cline-compatible state (sessions,
/// settings, MCP config, hub data) inside this app's own folder instead of the
/// shared `~/.cline`, so it never reads or writes an ordinary Cline install.
/// Inherited overrides are cleared on purpose: a stray `CLINE_DATA_DIR` from the
/// user's shell would otherwise silently point us back at another product's data.
/// `ROGUE_AGENT_HOME` is the supported override.
fn isolate_app_data() {
    let base = std::env::var_os("ROGUE_AGENT_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("LOCALAPPDATA")
                .filter(|value| !value.is_empty())
                .map(|dir| PathBuf::from(dir).join("RogueAgent"))
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|dir| PathBuf::from(dir).join(".independent-agent"))
        });
    let Some(base) = base else {
        app_log!("[isolation] no home directory found; refusing to fall back to ~/.cline");
        std::process::exit(1);
    };
    let cline_dir = base.join("cline");
    if let Err(error) = fs::create_dir_all(&cline_dir) {
        app_log!(
            "[isolation] cannot create {}: {error}",
            cline_dir.display()
        );
        std::process::exit(1);
    }
    for name in [
        "CLINE_DATA_DIR",
        "CLINE_SESSION_DATA_DIR",
        "CLINE_KANBAN_DATA_DIR",
        "CLINE_MCP_SETTINGS_PATH",
        "CLINE_TEAM_DATA_DIR",
        "CLINE_CONNECTOR_DATA_DIR",
    ] {
        std::env::remove_var(name);
    }
    std::env::set_var("CLINE_DIR", &cline_dir);
    std::env::set_var("ROGUE_ISOLATE_AGENTS", "1");
}

fn main() {
    app_log::install_panic_hook();
    // Must stay first: WebKitGTK reads the environment while initializing,
    // and the variable has to be in place before any thread exists.
    #[cfg(target_os = "linux")]
    linux_webview::configure_environment();

    // Before any child process (hub, backend) is spawned, so they inherit it.
    #[cfg(windows)]
    std::env::set_var("NoDefaultCurrentDirectoryInExePath", "1");
    isolate_app_data();

    let desktop_backend = Arc::new(DesktopBackendState::default());
    let launch_cwd = std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| ".".to_string());
    let workspace_root = resolve_workspace_root(&launch_cwd);

    tauri::Builder::default()
        // Closing the window only hides it, so on Windows a second launch from
        // Start used to start another full copy (tray icon, sidecar) instead
        // of showing this one. Must be the first plugin so the duplicate exits
        // before setup creates the tray icon or spawns the sidecar. Keyed on
        // the bundle identifier, so Cline and Cline Beta still run side by side.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(desktop_backend)
        .manage(Arc::new(UpdateState::default()))
        .manage(DesktopActionState::default())
        .manage(CloseGuardState::default())
        .manage(win_telemetry::SleepGuardState::new())
        .setup(move |app| {
            app.manage(AppContext {
                launch_cwd: launch_cwd.clone(),
                workspace_root: workspace_root.clone(),
                resource_dir: app.path().resource_dir()?,
            });
            if tauri::is_dev() {
                if let (Some(window), Some(product_name)) = (
                    app.get_webview_window(MAIN_WINDOW_LABEL),
                    app.config().product_name.as_deref(),
                ) {
                    window.set_title(product_name)?;
                }
            }
            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                clamp_main_window_to_work_area(&window);
            }
            // Safety net: if the page never reports a first paint, show the
            // window anyway so the app can never stay invisible.
            {
                let app_handle = app.handle().clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(6));
                    window_ready(app_handle);
                });
            }
            #[cfg(target_os = "macos")]
            if let Err(error) = macos_notification::configure(app.handle()) {
                app_log!("[notification] setup failed: {error}");
            }
            // Dev builds are not installed app bundles, so there is nothing the
            // updater could meaningfully check or replace.
            let updater_available = !cfg!(debug_assertions) && updates_enabled(app.handle());
            let check_for_updates = updater_available
                .then(|| {
                    MenuItem::with_id(
                        app,
                        CHECK_FOR_UPDATES_MENU_ID,
                        update_menu_item_text(&UpdateStatus::default()),
                        true,
                        None::<&str>,
                    )
                })
                .transpose()?;
            #[cfg(target_os = "macos")]
            setup_application_menu(app, check_for_updates.as_ref())?;
            setup_tray_icon(app, check_for_updates)?;
            let app_context = app.state::<AppContext>().inner().clone();
            let backend_state = app.state::<Arc<DesktopBackendState>>().inner().clone();
            let state_for_start = backend_state.clone();
            let context_for_start = app_context.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) =
                    ensure_desktop_backend_started(&state_for_start, &context_for_start)
                {
                    app_log!("[desktop-backend] startup failed: {error}");
                }
            });
            if updater_available {
                let update_state = app.state::<Arc<UpdateState>>().inner().clone();
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    run_update_loop(app_handle, update_state).await;
                });
            }
            thread::spawn(move || {
                let mut backoff_secs = 5u64;
                loop {
                    thread::sleep(Duration::from_secs(backoff_secs));
                    if backend_state.is_shutting_down() {
                        break;
                    }
                    match ensure_desktop_backend_started(&backend_state, &app_context) {
                        Ok(()) => backoff_secs = 5,
                        Err(error) => {
                            app_log!("[desktop-backend] health check failed: {error}");
                            backoff_secs = (backoff_secs * 2).min(60);
                        }
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == MAIN_WINDOW_LABEL {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let minimize = window
                        .app_handle()
                        .state::<CloseGuardState>()
                        .minimize_to_tray
                        .load(AtomicOrdering::Acquire);
                    api.prevent_close();
                    if minimize {
                        let _ = window.hide();
                    } else {
                        handle_close_request(window);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_backend_endpoint,
            pick_workspace_directory,
            open_mcp_settings_file,
            get_update_status,
            restart_to_apply_update,
            check_for_update_now,
            set_app_icon,
            show_session_notification,
            drain_desktop_actions,
            set_tray_status,
            set_minimize_to_tray,
            relaunch_app,
            quit_app,
            set_background_servers,
            window_ready,
            win_telemetry::get_gpu_memory_snapshot,
            win_telemetry::set_prevent_idle_sleep
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri app")
        .run(|app_handle, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => show_main_window(app_handle),
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                app_handle
                    .state::<win_telemetry::SleepGuardState>()
                    .set_active(false);
                let keep: Vec<u32> = app_handle
                    .state::<CloseGuardState>()
                    .keep_on_quit
                    .lock()
                    .map(|list| list.clone())
                    .unwrap_or_default();
                app_handle
                    .state::<Arc<DesktopBackendState>>()
                    .inner()
                    .stop_keeping(&keep);
            }
            _ => {}
        });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn macos_bundle_declares_voice_input_permissions() {
        let info_plist = include_str!("../Info.plist");
        assert!(info_plist.contains("<key>NSMicrophoneUsageDescription</key>"));
        assert!(info_plist.contains("<key>NSSpeechRecognitionUsageDescription</key>"));

        let entitlements = include_str!("../entitlements.plist");
        assert!(entitlements.contains("<key>com.apple.security.device.audio-input</key>"));
    }

    #[test]
    fn backend_bundle_uses_only_the_running_apps_resource_directory() {
        let relative = Path::new("bin").join("desktop-backend").join("index.js");
        for resource_dir in [
            Path::new("/Applications/Cline.app/Contents/Resources"),
            Path::new("C:/Program Files/Cline"),
            Path::new("/usr/lib/Cline"),
            Path::new("/usr/lib/Cline Beta"),
            Path::new("/usr/lib/Cline Nightly"),
        ] {
            assert_eq!(
                desktop_backend_bundle_candidates(resource_dir),
                vec![resource_dir.join(&relative)]
            );
        }
    }

    #[test]
    fn oversized_window_is_clamped_to_the_work_area() {
        // 1920x1080 at 150% scaling: 1280x720 logical work area (minus a
        // 40px-tall taskbar already excluded from the work area) cannot hold
        // the configured 1500x980 window (cline/cline#14270).
        let clamped = clamped_inner_window_size(
            (1500.0, 980.0),
            (1280.0, 693.0),
            (16.0, 39.0), // typical Windows decorated-frame chrome
        );
        assert_eq!(clamped, Some((1264.0, 654.0)));
    }

    #[test]
    fn window_that_fits_is_left_alone() {
        assert_eq!(
            clamped_inner_window_size((1500.0, 980.0), (2560.0, 1400.0), (16.0, 39.0)),
            None
        );
        // Exactly filling the available space needs no resize either.
        assert_eq!(
            clamped_inner_window_size((1264.0, 654.0), (1280.0, 693.0), (16.0, 39.0)),
            None
        );
    }

    #[test]
    fn nonsense_work_area_never_collapses_the_window() {
        assert_eq!(
            clamped_inner_window_size((1500.0, 980.0), (0.0, 0.0), (16.0, 39.0)),
            None
        );
        assert_eq!(
            clamped_inner_window_size((1500.0, 980.0), (10.0, 30.0), (16.0, 39.0)),
            None
        );
    }

    #[test]
    fn desktop_actions_are_buffered_in_order_until_drained() {
        let state = DesktopActionState::default();
        state.enqueue(DesktopAction::NewSession);
        state.enqueue(DesktopAction::OpenSession {
            session_id: "session-1".to_string(),
        });

        assert_eq!(
            state.drain(),
            vec![
                DesktopAction::NewSession,
                DesktopAction::OpenSession {
                    session_id: "session-1".to_string(),
                },
            ]
        );
        assert!(state.drain().is_empty());
    }

    #[test]
    fn approve_button_approves_and_does_not_open() {
        let approve = notify_rust::NotificationResponse::Action(
            NOTIFICATION_APPROVE_ACTION.to_string(),
        );
        let open = notify_rust::NotificationResponse::Action("open-session".to_string());
        assert!(notification_response_approves(&approve));
        assert!(!notification_response_opens_session(&approve));
        assert!(notification_response_opens_session(&open));
        assert!(!notification_response_approves(&open));
        assert!(notification_response_opens_session(
            &notify_rust::NotificationResponse::Default
        ));
    }

    #[test]
    fn desktop_session_actions_serialize_for_the_webview() {
        let action = DesktopAction::OpenSession {
            session_id: "session-1".to_string(),
        };

        assert_eq!(
            serde_json::to_value(action).unwrap(),
            serde_json::json!({
                "type": "open-session",
                "sessionId": "session-1",
            })
        );
    }

    #[test]
    fn only_notification_activation_opens_a_session() {
        assert!(notification_response_opens_session(
            &notify_rust::NotificationResponse::Default
        ));
        assert!(notification_response_opens_session(
            &notify_rust::NotificationResponse::Action("open-session".to_string())
        ));
        assert!(!notification_response_opens_session(
            &notify_rust::NotificationResponse::Closed(notify_rust::CloseReason::Dismissed)
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn application_menu_ids_map_to_desktop_actions() {
        assert_eq!(
            application_menu_action(VIEW_ZOOM_IN_MENU_ID),
            Some(DesktopAction::ZoomIn)
        );
        assert_eq!(
            application_menu_action(VIEW_ZOOM_OUT_MENU_ID),
            Some(DesktopAction::ZoomOut)
        );
        assert_eq!(
            application_menu_action(VIEW_ZOOM_RESET_MENU_ID),
            Some(DesktopAction::ZoomReset)
        );
        assert_eq!(
            application_menu_action(EXPORT_DIAGNOSTICS_MENU_ID),
            Some(DesktopAction::ExportDiagnostics)
        );
        assert_eq!(
            serde_json::to_value(DesktopAction::ExportDiagnostics).unwrap(),
            serde_json::json!({ "type": "export-diagnostics" })
        );
        assert_eq!(application_menu_action("unknown"), None);
    }

    #[test]
    fn tray_status_prioritizes_update_progress_over_hub_health() {
        let status = |state: &str| UpdateStatus {
            state: state.to_string(),
            version: None,
            error: None,
        };

        assert_eq!(tray_status_text(&status("idle"), true), "Status: Healthy");
        assert_eq!(
            tray_status_text(&status("idle"), false),
            "Status: Hub Disconnected"
        );
        assert_eq!(
            tray_status_text(&status("checking"), false),
            "Status: Checking for Updates"
        );
        assert_eq!(
            tray_status_text(&status("downloading"), false),
            "Status: Downloading Update"
        );
        assert_eq!(
            tray_status_text(&status("ready"), false),
            "Status: Update Available"
        );
        assert_eq!(
            tray_status_text(&status("error"), false),
            "Status: Update Check Failed"
        );
    }

    #[test]
    fn check_for_updates_menu_item_follows_updater_state() {
        let status = |state: &str, version: Option<&str>| UpdateStatus {
            state: state.to_string(),
            version: version.map(str::to_string),
            error: None,
        };

        let idle = status("idle", None);
        assert_eq!(update_menu_item_text(&idle), "Check for Updates...");
        assert!(update_menu_item_enabled(&idle));
        let failed = status("error", None);
        assert_eq!(update_menu_item_text(&failed), "Check for Updates...");
        assert!(update_menu_item_enabled(&failed));

        let checking = status("checking", None);
        assert_eq!(update_menu_item_text(&checking), "Checking for Updates...");
        assert!(!update_menu_item_enabled(&checking));
        let downloading = status("downloading", Some("1.2.3"));
        assert_eq!(
            update_menu_item_text(&downloading),
            "Downloading Update v1.2.3..."
        );
        assert!(!update_menu_item_enabled(&downloading));

        let ready = status("ready", Some("1.2.3"));
        assert_eq!(update_menu_item_text(&ready), "Restart to Update to v1.2.3");
        assert!(update_menu_item_enabled(&ready));
    }

    #[test]
    fn check_for_updates_action_serializes_for_the_webview() {
        assert_eq!(
            serde_json::to_value(DesktopAction::CheckForUpdates).unwrap(),
            serde_json::json!({ "type": "check-for-updates" })
        );
    }

    #[test]
    fn tray_session_count_updates_menu_tooltip_and_badge_copy() {
        assert_eq!(running_sessions_text(0), "0 sessions running");
        assert_eq!(running_sessions_text(1), "1 session running");
        assert_eq!(running_sessions_text(3), "3 sessions running");
        assert_eq!(tray_tooltip_text("Cline", 0, 0), "Cline");
        assert_eq!(tray_tooltip_text("Cline", 3, 0), "Cline — 3 sessions running");
        assert_eq!(
            tray_tooltip_text("Cline Beta", 2, 0),
            "Cline Beta — 2 sessions running"
        );
        assert_eq!(
            tray_tooltip_text("Rogue Agent", 2, 1),
            "Rogue Agent — 1 approval waiting"
        );
        assert_eq!(
            tray_tooltip_text("Rogue Agent", 2, 3),
            "Rogue Agent — 3 approvals waiting"
        );
        assert_eq!(tray_badge_text(0), None);
        assert_eq!(tray_badge_text(3), Some("3".to_string()));
    }

    /// A stand-in sidecar that stays alive without ever publishing a ready
    /// line — the endpoint-pending startup window that used to trigger
    /// duplicate spawns.
    fn spawn_pending_sidecar() -> Result<Child, String> {
        Command::new("sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())
    }

    #[test]
    fn repeated_startup_checks_reuse_live_child_while_endpoint_pending() {
        let state = Arc::new(DesktopBackendState::default());
        let spawn_count = AtomicUsize::new(0);
        for _ in 0..3 {
            ensure_desktop_backend_started_with(&state, || {
                spawn_count.fetch_add(1, Ordering::SeqCst);
                spawn_pending_sidecar()
            })
            .expect("startup check should succeed");
        }
        assert_eq!(spawn_count.load(Ordering::SeqCst), 1);
        // Kill the fake sidecar directly so stop() doesn't wait out its
        // graceful-exit window.
        if let Ok(mut guard) = state.process.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
        }
        state.stop();
    }

    #[test]
    fn concurrent_startup_checks_spawn_exactly_one_child() {
        let state = Arc::new(DesktopBackendState::default());
        let spawn_count = Arc::new(AtomicUsize::new(0));
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let state = state.clone();
                let spawn_count = spawn_count.clone();
                thread::spawn(move || {
                    ensure_desktop_backend_started_with(&state, || {
                        spawn_count.fetch_add(1, Ordering::SeqCst);
                        spawn_pending_sidecar()
                    })
                    .expect("startup check should succeed");
                })
            })
            .collect();
        for handle in handles {
            handle.join().expect("startup thread should not panic");
        }
        assert_eq!(spawn_count.load(Ordering::SeqCst), 1);
        if let Ok(mut guard) = state.process.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
        }
        state.stop();
    }

    /// The interleaving where only the recheck under the lock stands between
    /// shutdown and a fresh spawn: startup has passed its unlocked shutdown
    /// check, stop() marks shutdown while startup is still waiting for the
    /// process lock, and then startup acquires the lock. Played out directly
    /// on one thread so the ordering is exact rather than scheduled.
    #[test]
    fn startup_queued_on_process_lock_does_not_spawn_after_shutdown() {
        let state = Arc::new(DesktopBackendState::default());
        let spawn_count = AtomicUsize::new(0);

        assert!(!state.is_shutting_down(), "the unlocked check passes");
        state.shutting_down.store(true, AtomicOrdering::Release);
        let process_guard = state.process.lock().expect("process lock should succeed");
        ensure_desktop_backend_started_locked(&state, process_guard, || {
            spawn_count.fetch_add(1, Ordering::SeqCst);
            spawn_pending_sidecar()
        })
        .expect("shutdown should make startup a no-op");

        assert_eq!(spawn_count.load(Ordering::SeqCst), 0);
    }

    /// A stand-in sidecar that publishes a ready line like the real one and
    /// then stays alive.
    fn spawn_ready_sidecar(endpoint: &str) -> Result<Child, String> {
        Command::new("sh")
            .arg("-c")
            .arg(format!(
                "printf '%s\\n' '{{\"type\":\"ready\",\"wsEndpoint\":\"{endpoint}\"}}'; sleep 30"
            ))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())
    }

    /// A stand-in sidecar that exits immediately without publishing —
    /// the "first spawn lost a startup race" failure from issue #14129.
    fn spawn_exiting_sidecar() -> Result<Child, String> {
        Command::new("true")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())
    }

    fn wait_until_tracked_child_exits(state: &Arc<DesktopBackendState>) {
        for _ in 0..200 {
            let exited = state
                .process
                .lock()
                .ok()
                .map(|mut guard| match guard.as_mut() {
                    Some(child) => !matches!(child.try_wait(), Ok(None)),
                    None => true,
                })
                .unwrap_or(false);
            if exited {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("tracked child did not exit in time");
    }

    #[test]
    fn endpoint_wait_returns_the_endpoint_published_by_a_live_child() {
        let state = Arc::new(DesktopBackendState::default());
        ensure_desktop_backend_started_with(&state, || {
            spawn_ready_sidecar("ws://127.0.0.1:3126/transport?approval_token=t")
        })
        .expect("startup should succeed");

        let endpoint = wait_for_desktop_backend_endpoint(
            &state,
            Duration::from_secs(10),
            Duration::from_millis(10),
            Duration::from_millis(100),
            || panic!("a live child must not be respawned"),
        )
        .expect("endpoint should become ready");
        assert_eq!(endpoint, "ws://127.0.0.1:3126/transport?approval_token=t");

        if let Ok(mut guard) = state.process.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
        }
        state.stop();
    }

    /// The launch race from issues #14201/#14129: the first sidecar exits
    /// before publishing its endpoint. The wait must respawn it and keep
    /// waiting for the replacement's ready line instead of failing the
    /// webview's endpoint request.
    #[test]
    fn endpoint_wait_respawns_a_dead_child_and_returns_its_successor_endpoint() {
        let state = Arc::new(DesktopBackendState::default());
        ensure_desktop_backend_started_with(&state, spawn_exiting_sidecar)
            .expect("startup should succeed");
        wait_until_tracked_child_exits(&state);

        let respawn_count = AtomicUsize::new(0);
        let endpoint = wait_for_desktop_backend_endpoint(
            &state,
            Duration::from_secs(10),
            Duration::from_millis(10),
            Duration::from_millis(50),
            || {
                respawn_count.fetch_add(1, Ordering::SeqCst);
                ensure_desktop_backend_started_with(&state, || {
                    spawn_ready_sidecar("ws://127.0.0.1:3126/transport?approval_token=respawned")
                })
            },
        )
        .expect("endpoint should become ready after the respawn");
        assert_eq!(
            endpoint,
            "ws://127.0.0.1:3126/transport?approval_token=respawned"
        );
        assert!(respawn_count.load(Ordering::SeqCst) >= 1);

        if let Ok(mut guard) = state.process.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
        }
        state.stop();
    }

    #[test]
    fn endpoint_wait_paces_respawns_of_a_crash_looping_child() {
        let state = Arc::new(DesktopBackendState::default());
        ensure_desktop_backend_started_with(&state, spawn_exiting_sidecar)
            .expect("startup should succeed");
        wait_until_tracked_child_exits(&state);

        let respawn_count = AtomicUsize::new(0);
        let result = wait_for_desktop_backend_endpoint(
            &state,
            Duration::from_millis(400),
            Duration::from_millis(10),
            Duration::from_millis(150),
            || {
                respawn_count.fetch_add(1, Ordering::SeqCst);
                ensure_desktop_backend_started_with(&state, spawn_exiting_sidecar)
            },
        );
        assert_eq!(
            result,
            Err("desktop backend endpoint not ready".to_string())
        );
        // 400ms window with a 150ms backoff allows the initial respawn plus
        // at most a few paced ones — not one per 10ms poll tick.
        let respawns = respawn_count.load(Ordering::SeqCst);
        assert!(
            (1..=4).contains(&respawns),
            "expected paced respawns, got {respawns}"
        );
        state.stop();
    }

    #[test]
    fn endpoint_wait_times_out_while_the_child_stays_pending() {
        let state = Arc::new(DesktopBackendState::default());
        ensure_desktop_backend_started_with(&state, spawn_pending_sidecar)
            .expect("startup should succeed");

        let result = wait_for_desktop_backend_endpoint(
            &state,
            Duration::from_millis(200),
            Duration::from_millis(10),
            Duration::from_millis(100),
            || panic!("a live child must not be respawned"),
        );
        assert_eq!(
            result,
            Err("desktop backend endpoint not ready".to_string())
        );

        if let Ok(mut guard) = state.process.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
        }
        state.stop();
    }

    #[test]
    fn endpoint_wait_stops_when_shutdown_begins() {
        let state = Arc::new(DesktopBackendState::default());
        state.shutting_down.store(true, AtomicOrdering::Release);

        let result = wait_for_desktop_backend_endpoint(
            &state,
            Duration::from_secs(10),
            Duration::from_millis(10),
            Duration::from_millis(100),
            || panic!("shutdown must not respawn"),
        );
        assert_eq!(result, Err("desktop backend is shutting down".to_string()));
    }

    #[test]
    fn endpoint_wait_surfaces_a_permanent_respawn_failure() {
        let state = Arc::new(DesktopBackendState::default());
        ensure_desktop_backend_started_with(&state, spawn_exiting_sidecar)
            .expect("startup should succeed");
        wait_until_tracked_child_exits(&state);

        let result = wait_for_desktop_backend_endpoint(
            &state,
            Duration::from_secs(10),
            Duration::from_millis(10),
            Duration::from_millis(50),
            || Err("desktop backend sidecar not found".to_string()),
        );
        assert_eq!(result, Err("desktop backend sidecar not found".to_string()));
        state.stop();
    }

    #[test]
    fn exited_child_is_replaced_on_next_startup_check() {
        let state = Arc::new(DesktopBackendState::default());
        let spawn_count = AtomicUsize::new(0);
        let spawn_exiting = || {
            spawn_count.fetch_add(1, Ordering::SeqCst);
            Command::new("true")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| e.to_string())
        };
        ensure_desktop_backend_started_with(&state, || spawn_exiting())
            .expect("startup check should succeed");
        // Wait for the first child to exit so the next check sees a dead one.
        for _ in 0..100 {
            let exited = state
                .process
                .lock()
                .ok()
                .map(|mut guard| match guard.as_mut() {
                    Some(child) => !matches!(child.try_wait(), Ok(None)),
                    None => true,
                })
                .unwrap_or(false);
            if exited {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        ensure_desktop_backend_started_with(&state, || spawn_exiting())
            .expect("startup check should succeed");
        assert_eq!(spawn_count.load(Ordering::SeqCst), 2);
        state.stop();
    }
}

#[cfg(test)]
mod hub_owner_tests {
    use super::*;

    #[test]
    fn hub_owner_marker_is_read_and_matched_by_sidecar_pid() {
        let dir = std::env::temp_dir().join(format!("rogue-hub-marker-{}", std::process::id()));
        let path = hub_owner_marker_path(&dir);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            r#"{"ownerPid":4242,"hubPid":9001,"envFingerprint":"abc","startedAt":"t"}"#,
        )
        .unwrap();
        let marker = read_hub_owner_marker(&path).expect("marker parses");
        assert!(marker_owned_by(&marker, 4242));
        assert!(!marker_owned_by(&marker, 4243));
        fs::write(&path, "{ torn").unwrap();
        assert_eq!(read_hub_owner_marker(&path), None);
        assert_eq!(read_hub_owner_marker(&dir.join("missing.json")), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stop_owned_hub_ignores_a_marker_owned_by_someone_else() {
        // No CLI path configured: there is no plan, nothing is spawned.
        let state = DesktopBackendState::default();
        assert!(state.plan_owned_hub_stop(1, &[]).is_none());
    }
}

/// Wave 12, item 2: the process-tree, kept-server and quit tests that really
/// start and end processes. They run on Windows, where the app runs; the
/// plain logic tests in `close_guard` only worked on lists of numbers.
#[cfg(all(test, windows))]
mod windows_process_tests {
    use super::*;
    use std::collections::HashSet;

    /// Wave 14: these tests start and end real process trees and read the whole
    /// process table. Run side by side on a busy PC the table reads get slow and
    /// one test sees another's processes, so they take turns.
    static PROCESS_TESTS: Mutex<()> = Mutex::new(());

    fn serial() -> MutexGuard<'static, ()> {
        PROCESS_TESTS.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A three-level tree: this child (cmd), a second cmd under it, and a
    /// ping that sleeps for a minute under that.
    fn spawn_tree() -> Child {
        let mut command = Command::new(system_exe(r"System32\cmd.exe"));
        command
            .args(["/D", "/C", "cmd.exe /D /C ping -n 60 127.0.0.1 > nul"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console_window(&mut command);
        command.spawn().expect("start the test process tree")
    }

    /// Waits until the whole tree below `root` shows up in the process table.
    fn tree_below(root: u32) -> Vec<u32> {
        for _ in 0..80 {
            let found = close_guard::descendants(&snapshot_process_table(), root);
            if found.len() >= 2 {
                return found;
            }
            thread::sleep(Duration::from_millis(250));
        }
        panic!("the test tree below {root} never appeared");
    }

    fn alive(pid: u32) -> bool {
        snapshot_process_table().iter().any(|(p, _)| *p == pid)
    }

    fn all_gone(pids: &[u32]) -> bool {
        for _ in 0..80 {
            let table = snapshot_process_table();
            if pids.iter().all(|pid| !table.iter().any(|(p, _)| p == pid)) {
                return true;
            }
            thread::sleep(Duration::from_millis(250));
        }
        false
    }

    fn cleanup(mut child: Child) {
        kill_process_trees(&[child.id()]);
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn a_pid_with_another_start_time_or_none_is_never_killed() {
        let _serial = serial();
        let child = spawn_tree();
        let root = child.id();
        let _ = tree_below(root);
        let (_table, born) = snapshot_process_table_with_times();
        let real = *born.get(&root).expect("the start time of the test root");
        // A recorded time that does not match looks like a reused pid.
        let mut other = close_guard::ProcessBorn::new();
        other.insert(root, real + 1);
        kill_processes_verified(&[root], &other);
        assert!(alive(root), "a pid with a different start time was ended");
        // A pid with no recorded start time is not trusted either.
        kill_processes_verified(&[root], &close_guard::ProcessBorn::new());
        assert!(alive(root), "a pid with unknown identity was ended");
        // The same start time is the same process: it is ended.
        let mut same = close_guard::ProcessBorn::new();
        same.insert(root, real);
        kill_processes_verified(&[root], &same);
        assert!(all_gone(&[root]), "the matching process was not ended");
        cleanup(child);
    }

    #[test]
    fn the_process_table_sees_a_real_child_tree() {
        let _serial = serial();
        let child = spawn_tree();
        let below = tree_below(child.id());
        assert!(below.len() >= 2, "expected cmd and ping below the root: {below:?}");
        assert!(!below.contains(&child.id()));
        cleanup(child);
    }

    #[test]
    fn kill_process_trees_ends_the_root_and_everything_below_it() {
        let _serial = serial();
        let mut child = spawn_tree();
        let root = child.id();
        let below = tree_below(root);
        kill_process_trees(&[root]);
        let _ = child.wait();
        let mut everyone = below.clone();
        everyone.push(root);
        assert!(all_gone(&everyone), "still running after kill: {everyone:?}");
    }

    #[test]
    fn kept_server_and_its_children_survive_a_quit_that_ends_the_rest() {
        let _serial = serial();
        let kept = spawn_tree();
        let doomed_root = spawn_tree();
        let kept_below = tree_below(kept.id());
        let doomed_below = tree_below(doomed_root.id());
        let table = snapshot_process_table();
        let keep = close_guard::kept_tree(&table, &[kept.id()]);
        let mut doomed: Vec<u32> = close_guard::descendants(&table, doomed_root.id());
        doomed.push(doomed_root.id());
        let doomed: Vec<u32> = doomed.into_iter().filter(|p| !keep.contains(p)).collect();
        assert!(doomed.iter().all(|p| !kept_below.contains(p)));
        kill_processes(&doomed);
        let mut gone = doomed_below.clone();
        gone.push(doomed_root.id());
        assert!(all_gone(&gone), "the unkept tree is still running");
        assert!(alive(kept.id()), "the kept server was ended");
        assert!(
            kept_below.iter().all(|p| alive(*p)),
            "something below the kept server was ended"
        );
        cleanup(kept);
        let mut doomed_root = doomed_root;
        let _ = doomed_root.wait();
    }

    #[test]
    fn a_late_sweep_finds_children_orphaned_when_their_parent_died() {
        let _serial = serial();
        let mut child = spawn_tree();
        let root = child.id();
        let known: Vec<u32> = Vec::new();
        let below = tree_below(root);
        // Only the root dies: Windows leaves the children pointing at its pid.
        kill_processes(&[root]);
        let _ = child.wait();
        assert!(all_gone(&[root]));
        let late = close_guard::new_descendants(
            &snapshot_process_table(),
            root,
            &known,
            std::process::id(),
        );
        let late_set: HashSet<u32> = late.iter().copied().collect();
        assert!(
            below.iter().any(|p| late_set.contains(p)),
            "no orphan found below the dead root: {late:?} vs {below:?}"
        );
        assert!(!late_set.contains(&std::process::id()));
        kill_process_trees(&late);
        assert!(all_gone(&late));
    }

    #[test]
    fn closing_asks_before_it_ends_a_running_task_or_a_server() {
        let _serial = serial();
        use close_guard::{decide_close_with_servers, CloseAction};
        assert_eq!(decide_close_with_servers(0, 0, false), CloseAction::Quit);
        assert_eq!(decide_close_with_servers(1, 0, false), CloseAction::Prompt);
        assert_eq!(decide_close_with_servers(0, 2, false), CloseAction::PromptServers);
        // Wave 13 (adapted): a task plus servers asks the task question, then the server one.
        assert_eq!(
            decide_close_with_servers(1, 2, false),
            CloseAction::PromptTaskThenServers
        );
        assert_eq!(decide_close_with_servers(1, 0, true), CloseAction::Ignore);
    }

    #[test]
    fn capture_reads_output_larger_than_the_pipe_buffer() {
        // 20000 lines is about 360 KB, far past the 64 KB pipe buffer.
        let mut command = Command::new(system_exe(r"System32\cmd.exe"));
        command
            .args(["/D", "/C", "for /L %i in (1,1,20000) do @echo 123456789012345"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        hide_console_window(&mut command);
        let text = run_capture_with_timeout(command, Duration::from_secs(20))
            .expect("the large output is read in full");
        assert!(text.lines().count() >= 20000, "got {} lines", text.lines().count());
    }

    // Wave 27, item 3: Windows tools come from SYSTEMROOT, not from PATH.
    #[test]
    fn system_tools_use_the_full_windows_path() {
        use std::ffi::OsStr;
        assert_eq!(
            system_path(Some(OsStr::new(r"C:\Windows")), r"System32\taskkill.exe"),
            PathBuf::from(r"C:\Windows\System32\taskkill.exe")
        );
        assert_eq!(
            system_path(
                Some(OsStr::new(r"D:\WIN")),
                r"System32\WindowsPowerShell\v1.0\powershell.exe"
            ),
            PathBuf::from(r"D:\WIN\System32\WindowsPowerShell\v1.0\powershell.exe")
        );
        assert_eq!(
            system_path(Some(OsStr::new(r"C:\Windows")), "explorer.exe"),
            PathBuf::from(r"C:\Windows\explorer.exe")
        );
    }

    #[test]
    fn win32_job_object_and_native_process_snapshot_work() {
        #[cfg(target_pointer_width = "64")]
        assert_eq!(
            std::mem::size_of::<win32_proc::JobObjectExtendedLimitInformation>(),
            144
        );
        let job = win32_proc::WindowsJobGuard::new().expect("create Win32 job object");
        assert!(job.disarm_kill_on_close());

        let (table, born) = snapshot_process_table_with_times();
        let my_pid = std::process::id();
        assert!(table.iter().any(|(pid, _)| *pid == my_pid));
        assert!(born.get(&my_pid).copied().unwrap_or(0) > 0);

        let backend = DesktopBackendState::default();
        if let Ok(mut guard) = backend.child_job.lock() {
            *guard = Some(win32_proc::WindowsJobGuard::new().expect("job"));
        }
        backend.stop_keeping(&[]);
        assert!(backend.is_shutting_down());
    }

    #[test]
    fn system_tools_fall_back_to_the_bare_name_only_without_systemroot() {
        use std::ffi::OsStr;
        assert_eq!(system_path(None, r"System32\taskkill.exe"), PathBuf::from("taskkill.exe"));
        assert_eq!(
            system_path(Some(OsStr::new("")), r"System32\WindowsPowerShell\v1.0\powershell.exe"),
            PathBuf::from("powershell.exe")
        );
    }

    // Wave 27, item 1: a folder name with & is one argument, never a second command.
    #[test]
    fn opening_a_path_with_an_ampersand_passes_it_as_one_argument() {
        use std::ffi::OsStr;
        let path = Path::new(r"C:\Users\me\Projects & Notes\settings.json");
        let (program, args) = windows_open_command(Some(OsStr::new(r"C:\Windows")), path);
        assert_eq!(program, PathBuf::from(r"C:\Windows\explorer.exe"));
        assert_eq!(args, vec![path.as_os_str().to_os_string()]);
    }

    // Wave 27, item 2: the process-time lookup is split into small batches.
    #[test]
    fn pid_lookups_are_batched_in_fifties() {
        let pids: Vec<u32> = (1..=120).collect();
        let sizes: Vec<usize> = pid_batches(&pids).iter().map(|b| b.len()).collect();
        assert_eq!(sizes, vec![50, 50, 20]);
        assert!(pid_batches(&[]).is_empty());
        assert_eq!(pid_batches(&[7]).len(), 1);
    }

    #[test]
    fn the_wmi_filter_names_every_pid_in_the_batch() {
        assert_eq!(pid_filter(&[4, 9]), "ProcessId=4 OR ProcessId=9");
    }

    #[test]
    fn creation_times_for_many_pids_come_back_for_the_ones_that_exist() {
        let _guard = serial();
        let mut pids: Vec<u32> = (900_001..=900_130).collect(); // none of these exist
        let own = std::process::id();
        pids.push(own);
        let found = read_creation_times(&pids);
        assert!(found.contains_key(&own), "own pid is found across batches");
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn capture_returns_when_a_grandchild_keeps_the_pipe_open() {
        // cmd exits at once; the background ping inherits stdout and holds the
        // pipe for about 30 s. The capture must not wait for it.
        let mut command = Command::new(system_exe(r"System32\cmd.exe"));
        command
            .args(["/D", "/C", "start /B ping -n 30 127.0.0.1 > nul & echo done"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        hide_console_window(&mut command);
        let started = Instant::now();
        let text = run_capture_with_timeout(command, Duration::from_secs(10));
        assert!(started.elapsed() < Duration::from_secs(8), "waited for the grandchild");
        assert!(text.unwrap_or_default().contains("done"));
    }

    #[test]
    fn capture_gives_up_on_a_command_that_does_not_finish() {
        let mut command = Command::new(system_exe(r"System32\cmd.exe"));
        command
            .args(["/D", "/C", "ping -n 30 127.0.0.1 > nul"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        hide_console_window(&mut command);
        let started = Instant::now();
        assert!(run_capture_with_timeout(command, Duration::from_millis(500)).is_none());
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}

