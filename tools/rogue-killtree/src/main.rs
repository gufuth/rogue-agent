//! rogue-killtree <pid>
//!
//! Ends a Windows process and every process it started. Built for Rogue Agent's
//! command runner because `taskkill /T /F` spends 0.9 to 2.5 s (8.6 s cold) on
//! this class of machine before it touches anything, even for a PID that does not
//! exist (verify/b25_logs/gap4_taskkill_overhead.txt). In that window a child the
//! user just cancelled keeps working.
//!
//! How it works:
//! 1. Snapshot every process (ToolHelp) and walk parent links from the root.
//!    A process counts as a child only if it was created at or after its parent,
//!    so a recycled parent PID cannot pull in an unrelated process.
//! 2. Every descendant is found before anything is ended. Ending the root first
//!    would break the walk for children that do not die with it.
//! 3. Each process is reopened and its creation time checked again before
//!    TerminateProcess, so a PID reused since the snapshot is left alone.
//! 4. Two more snapshots catch children started while the first pass ran.
//!
//! Exit codes: 0 root and all found descendants ended (or already gone),
//! 1 something could not be ended, 2 usage, 3 root not found.

#[cfg(not(windows))]
fn main() {
	eprintln!("rogue-killtree only runs on Windows");
	std::process::exit(2);
}

#[cfg(windows)]
fn main() {
	let mut args = std::env::args().skip(1);
	let root: u32 = match (args.next().and_then(|a| a.parse().ok()), args.next()) {
		(Some(pid), None) if pid != 0 => pid,
		_ => {
			eprintln!("usage: rogue-killtree <pid>");
			std::process::exit(2);
		}
	};
	std::process::exit(win::run(root));
}

#[cfg(windows)]
mod win {
	use std::collections::{BTreeMap, BTreeSet};
	use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE};
	use windows_sys::Win32::System::Diagnostics::ToolHelp::{
		CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
		TH32CS_SNAPPROCESS,
	};
	use windows_sys::Win32::System::Threading::{
		GetProcessTimes, OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION,
		PROCESS_TERMINATE,
	};

	/// (pid, parent pid) for every process in one snapshot.
	fn snapshot() -> Vec<(u32, u32)> {
		let mut out = Vec::new();
		unsafe {
			let snap: HANDLE = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
			if snap == INVALID_HANDLE_VALUE || snap.is_null() {
				return out;
			}
			let mut entry: PROCESSENTRY32W = std::mem::zeroed();
			entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
			if Process32FirstW(snap, &mut entry) != 0 {
				loop {
					out.push((entry.th32ProcessID, entry.th32ParentProcessID));
					if Process32NextW(snap, &mut entry) == 0 {
						break;
					}
				}
			}
			CloseHandle(snap);
		}
		out
	}

	fn filetime(ft: &FILETIME) -> u64 {
		((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64
	}

	unsafe fn creation_of(handle: HANDLE) -> Option<u64> {
		let mut created: FILETIME = std::mem::zeroed();
		let mut exited: FILETIME = std::mem::zeroed();
		let mut kernel: FILETIME = std::mem::zeroed();
		let mut user: FILETIME = std::mem::zeroed();
		if GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) == 0 {
			return None;
		}
		Some(filetime(&created))
	}

	fn creation_time(pid: u32) -> Option<u64> {
		unsafe {
			let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
			if h.is_null() {
				return None;
			}
			let t = creation_of(h);
			CloseHandle(h);
			t
		}
	}

	enum Ended {
		Killed,
		Gone,
		Failed(u32),
	}

	fn end(pid: u32, created: u64) -> Ended {
		unsafe {
			let h = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
			if h.is_null() {
				// Most often the process already exited between snapshot and here.
				return if creation_time(pid).is_none() { Ended::Gone } else { Ended::Failed(windows_sys::Win32::Foundation::GetLastError()) };
			}
			// PID reuse guard: only end the process we found.
			if creation_of(h) != Some(created) {
				CloseHandle(h);
				return Ended::Gone;
			}
			let ok = TerminateProcess(h, 1) != 0;
			let err = if ok { 0 } else { windows_sys::Win32::Foundation::GetLastError() };
			CloseHandle(h);
			if ok { Ended::Killed } else { Ended::Failed(err) }
		}
	}

	/// Adds every descendant of a known process found in `snap` to `known`.
	fn grow(known: &mut BTreeMap<u32, u64>, snap: &[(u32, u32)], me: u32) -> usize {
		let mut added = 0;
		loop {
			let mut changed = false;
			for &(pid, ppid) in snap {
				if pid == 0 || pid == me || known.contains_key(&pid) {
					continue;
				}
				let Some(&parent_created) = known.get(&ppid) else { continue };
				let Some(created) = creation_time(pid) else { continue };
				if created >= parent_created {
					known.insert(pid, created);
					added += 1;
					changed = true;
				}
			}
			if !changed {
				return added;
			}
		}
	}

	pub fn run(root: u32) -> i32 {
		let me = std::process::id();
		let Some(root_created) = creation_time(root) else {
			println!("not found: {root}");
			return 3;
		};
		let mut known: BTreeMap<u32, u64> = BTreeMap::new();
		known.insert(root, root_created);
		let mut ended: BTreeSet<u32> = BTreeSet::new();
		let (mut killed, mut gone, mut failed) = (0u32, 0u32, Vec::<(u32, u32)>::new());

		for pass in 0..3 {
			let found = grow(&mut known, &snapshot(), me);
			if pass > 0 && found == 0 {
				break;
			}
			// Root first so it cannot start anything new, then the rest.
			let order: Vec<(u32, u64)> = std::iter::once((root, root_created))
				.chain(known.iter().filter(|(p, _)| **p != root).map(|(p, c)| (*p, *c)))
				.filter(|(p, _)| !ended.contains(p))
				.collect();
			for (pid, created) in order {
				match end(pid, created) {
					Ended::Killed => killed += 1,
					Ended::Gone => gone += 1,
					Ended::Failed(e) => failed.push((pid, e)),
				}
				ended.insert(pid);
			}
		}

		println!("ended {killed}, already gone {gone}, failed {}", failed.len());
		for (pid, err) in &failed {
			println!("failed {pid} error {err}");
		}
		if failed.is_empty() { 0 } else { 1 }
	}
}
