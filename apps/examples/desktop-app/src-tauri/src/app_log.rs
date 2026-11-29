//! The app's own error log (Rogue Agent 1.0.0).
//!
//! The installed app is a Windows GUI program, so `eprintln!` goes nowhere and
//! a panic leaves nothing. Everything the Rust side wants to say about a
//! failure is appended to one plain text file, `app.log`, next to the sidecar's
//! `code.log`:  `%LOCALAPPDATA%\RogueAgent\cline\data\logs\app.log`.
//! The file is capped: when a line would push it past `MAX_BYTES` the old file
//! is moved to `app.log.1` (replacing the previous one) and a new file starts.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const FILE_NAME: &str = "app.log";
pub const MAX_BYTES: u64 = 2 * 1024 * 1024;

static LOG_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// Appends one line to `path`, rotating to `<path>.1` first when the line
/// would not fit under `max_bytes`. Never panics; returns whether it wrote.
pub fn append_capped(path: &Path, line: &str, max_bytes: u64) -> bool {
    let _guard = LOG_LOCK.get_or_init(|| Mutex::new(())).lock().ok();
    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    let incoming = line.len() as u64 + 1;
    let current = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    if current > 0 && current + incoming > max_bytes {
        let mut rotated = path.as_os_str().to_owned();
        rotated.push(".1");
        let rotated = PathBuf::from(rotated);
        let _ = fs::remove_file(&rotated);
        let _ = fs::rename(path, &rotated);
    }
    match OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut file) => writeln!(file, "{line}").is_ok(),
        Err(_) => false,
    }
}

/// `2026-11-13T22:00:00Z` from seconds since the Unix epoch.
pub fn iso_utc(epoch_secs: u64) -> String {
    let days = (epoch_secs / 86_400) as i64;
    let rem = epoch_secs % 86_400;
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

pub fn format_line(epoch_secs: u64, message: &str) -> String {
    // One line per entry: a multi-line panic message stays on one row.
    let flat = message.replace("\r\n", " | ").replace('\n', " | ");
    format!("{} {}", iso_utc(epoch_secs), flat.trim())
}

/// Where `app.log` lives: the app's data folder once it is set up, else the
/// same default the app would choose. `None` only when no home can be found.
pub fn log_path() -> Option<PathBuf> {
    let base = std::env::var_os("CLINE_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("ROGUE_AGENT_HOME")
                .filter(|value| !value.is_empty())
                .map(|dir| PathBuf::from(dir).join("cline"))
        })
        .or_else(|| {
            std::env::var_os("LOCALAPPDATA")
                .filter(|value| !value.is_empty())
                .map(|dir| PathBuf::from(dir).join("RogueAgent").join("cline"))
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .filter(|value| !value.is_empty())
                .map(|dir| PathBuf::from(dir).join(".independent-agent").join("cline"))
        })?;
    Some(base.join("data").join("logs").join(FILE_NAME))
}

/// Writes one timestamped line to `app.log` and to stderr (visible in dev).
pub fn record(message: &str) {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let line = format_line(secs, message);
    eprintln!("{line}");
    if let Some(path) = log_path() {
        append_capped(&path, &line, MAX_BYTES);
    }
}

/// Makes a panic anywhere in the app leave a line in `app.log`.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        record(&format!("[panic] {info}"));
        previous(info);
    }));
}

#[macro_export]
macro_rules! app_log {
    ($($arg:tt)*) => {
        $crate::app_log::record(&format!($($arg)*))
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rogue-app-log-{}-{name}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir.join("logs").join(FILE_NAME)
    }

    #[test]
    fn writes_a_line_and_creates_the_folder() {
        let path = temp_file("write");
        assert!(append_capped(&path, "[panic] boom", 1024));
        assert_eq!(fs::read_to_string(&path).unwrap(), "[panic] boom\n");
        let _ = fs::remove_dir_all(path.parent().unwrap().parent().unwrap());
    }

    #[test]
    fn rotates_to_dot_one_when_the_cap_is_reached() {
        let path = temp_file("rotate");
        assert!(append_capped(&path, "aaaaaaaaaa", 30));
        assert!(append_capped(&path, "bbbbbbbbbb", 30));
        assert!(append_capped(&path, "cccccccccc", 30));
        let rotated = PathBuf::from(format!("{}.1", path.display()));
        assert_eq!(fs::read_to_string(&rotated).unwrap(), "aaaaaaaaaa\nbbbbbbbbbb\n");
        assert_eq!(fs::read_to_string(&path).unwrap(), "cccccccccc\n");
        assert!(fs::metadata(&path).unwrap().len() <= 30);
        let _ = fs::remove_dir_all(path.parent().unwrap().parent().unwrap());
    }

    #[test]
    fn formats_a_timestamp_and_keeps_one_row_per_entry() {
        // 2026-11-13T22:00:00Z
        assert_eq!(iso_utc(1_794_607_200), "2026-11-13T22:00:00Z");
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(
            format_line(0, "a\nb\r\nc "),
            "1970-01-01T00:00:00Z a | b | c"
        );
    }
}
