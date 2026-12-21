use serde::Serialize;
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::thread;
use tauri::State;

#[derive(Clone, Debug, Serialize)]
pub struct GpuMemorySnapshot {
    pub available: bool,
    pub dedicated_used_mb: u64,
    pub dedicated_budget_mb: u64,
    pub shared_used_mb: u64,
    pub shared_budget_mb: u64,
    pub adapter_name: Option<String>,
}

impl Default for GpuMemorySnapshot {
    fn default() -> Self {
        Self {
            available: false,
            dedicated_used_mb: 0,
            dedicated_budget_mb: 0,
            shared_used_mb: 0,
            shared_budget_mb: 0,
            adapter_name: None,
        }
    }
}

pub struct SleepGuardState {
    tx: Mutex<Sender<bool>>,
}

impl SleepGuardState {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<bool>();
        let _ = thread::Builder::new()
            .name("rogue-sleep-guard".to_string())
            .spawn(move || {
                #[cfg(target_os = "windows")]
                {
                    use windows::Win32::System::Power::{
                        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
                    };
                    while let Ok(active) = rx.recv() {
                        unsafe {
                            if active {
                                let _ = SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
                            } else {
                                let _ = SetThreadExecutionState(ES_CONTINUOUS);
                            }
                        }
                    }
                    unsafe {
                        let _ = SetThreadExecutionState(ES_CONTINUOUS);
                    }
                }
                #[cfg(not(target_os = "windows"))]
                {
                    while rx.recv().is_ok() {}
                }
            });
        Self { tx: Mutex::new(tx) }
    }

    pub fn set_active(&self, active: bool) {
        if let Ok(guard) = self.tx.lock() {
            let _ = guard.send(active);
        }
    }
}

#[cfg(target_os = "windows")]
fn query_dxgi_memory() -> GpuMemorySnapshot {
    use windows::core::Interface;
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter3, IDXGIFactory4,
        DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
        DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL, DXGI_QUERY_VIDEO_MEMORY_INFO,
    };

    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory4>() else {
            return GpuMemorySnapshot::default();
        };

        let mut best: Option<(usize, GpuMemorySnapshot)> = None;
        let mut index: u32 = 0;

        loop {
            let Ok(adapter) = factory.EnumAdapters1(index) else {
                break;
            };
            index += 1;

            let Ok(desc) = adapter.GetDesc1() else {
                continue;
            };
            if (desc.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32)) != 0 {
                continue;
            }

            let Ok(adapter3) = adapter.cast::<IDXGIAdapter3>() else {
                continue;
            };

            let mut local_info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            let mut non_local_info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            if adapter3
                .QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut local_info)
                .is_err()
            {
                continue;
            }
            let _ = adapter3.QueryVideoMemoryInfo(
                0,
                DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL,
                &mut non_local_info,
            );

            let name_len = desc
                .Description
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(desc.Description.len());
            let name = String::from_utf16_lossy(&desc.Description[..name_len])
                .trim()
                .to_string();

            let snap = GpuMemorySnapshot {
                available: true,
                dedicated_used_mb: local_info.CurrentUsage / (1024 * 1024),
                dedicated_budget_mb: local_info.Budget / (1024 * 1024),
                shared_used_mb: non_local_info.CurrentUsage / (1024 * 1024),
                shared_budget_mb: non_local_info.Budget / (1024 * 1024),
                adapter_name: if name.is_empty() { None } else { Some(name) },
            };

            let dedicated_total = desc.DedicatedVideoMemory;
            if best
                .as_ref()
                .map_or(true, |(best_vram, _)| dedicated_total > *best_vram)
            {
                best = Some((dedicated_total, snap));
            }
        }

        best.map(|(_, snap)| snap).unwrap_or_default()
    }
}

#[cfg(not(target_os = "windows"))]
fn query_dxgi_memory() -> GpuMemorySnapshot {
    GpuMemorySnapshot::default()
}

#[tauri::command]
pub fn get_gpu_memory_snapshot() -> GpuMemorySnapshot {
    query_dxgi_memory()
}

#[tauri::command]
pub fn set_prevent_idle_sleep(state: State<'_, SleepGuardState>, active: bool) {
    state.set_active(active);
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn dxgi_reports_real_hardware_gpu_and_sleep_guard_toggles() {
        let snap = query_dxgi_memory();
        println!("DXGI snapshot: {snap:?}");
        assert!(snap.available, "Expected DXGI hardware adapter on Windows");
        assert!(
            snap.dedicated_budget_mb >= 4096,
            "Expected >= 4 GB dedicated VRAM, got {}",
            snap.dedicated_budget_mb
        );

        let guard = SleepGuardState::new();
        guard.set_active(true);
        guard.set_active(false);
    }
}
