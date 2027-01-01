#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod hid_win;

use hid_win::{HidDeviceInfo, HidManager};
use std::collections::HashMap;
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use windows_sys::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::Threading::{
    CreateEventW, ProcessExtensionPointDisablePolicy, SetEvent, SetProcessMitigationPolicy,
    WaitForSingleObject,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, MessageBoxW, SetWindowLongPtrW, GWLP_WNDPROC, MB_ICONWARNING, MB_OK,
    SC_KEYMENU, WM_SYSCOMMAND,
};

const WM_DEVICECHANGE: u32 = 0x0219;
const DBT_DEVNODES_CHANGED: usize = 0x0007;
const DBT_DEVICEARRIVAL: usize = 0x8000;
const DBT_DEVICEREMOVECOMPLETE: usize = 0x8004;
const INFINITE_WAIT: u32 = 0xFFFF_FFFF;

static ORIG_WNDPROC: AtomicIsize = AtomicIsize::new(0);
static USB_HOTPLUG_EVENT: AtomicIsize = AtomicIsize::new(0);
static USB_KNOB_EVENT: AtomicIsize = AtomicIsize::new(0);
static UI_READY: AtomicBool = AtomicBool::new(false);

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn enable_dll_injection_mitigation() {
    // Block legacy global SetWindowsHookEx / AppInit DLL injectors (e.g. RTSSHooks64.dll)
    // from injecting into the Ajazz AK820 Studio host process.
    let disable_extension_points: u32 = 1;
    unsafe {
        let _ = SetProcessMitigationPolicy(
            ProcessExtensionPointDisablePolicy,
            &disable_extension_points as *const u32 as *const core::ffi::c_void,
            std::mem::size_of::<u32>(),
        );
    }
}

fn parse_recovery_attempt() -> u32 {
    for arg in std::env::args() {
        if let Some(val) = arg.strip_prefix("--recovery-attempt=") {
            if let Ok(n) = val.parse::<u32>() {
                return n;
            }
        }
    }
    0
}

fn start_webview_startup_watchdog(recovery_attempt: u32) {
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(10_000));
        if UI_READY.load(Ordering::SeqCst) {
            return;
        }
        if recovery_attempt == 0 {
            if let Ok(exe) = std::env::current_exe() {
                let _ = Command::new(exe).arg("--recovery-attempt=1").spawn();
                std::process::exit(0);
            }
        }
        let title = to_wide("Ajazz AK820 Monochrome — WebView2 Startup Error");
        let msg = to_wide(
            "The WebView2 display engine failed to open after automatic recovery.\n\
             (Mesin tampilan WebView2 gagal terbuka setelah pemulihan otomatis.)\n\n\
             Most common cause on Windows: overlay hook conflict from RivaTuner Statistics Server / MSI Afterburner (RTSSHooks64.dll).\n\n\
             Permanent fix / Solusi permanen:\n\
             1. Open RivaTuner Statistics Server (RTSS) from the system tray.\n\
             2. Click '+' (Add) and add both 'Ajazz AK820 Monochrome.exe' and 'msedgewebview2.exe'.\n\
             3. Set 'Application detection level' to 'None', then relaunch this app.",
        );
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                msg.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONWARNING,
            );
        }
        std::process::exit(1);
    });
}

#[tauri::command]
fn app_ui_ready() {
    UI_READY.store(true, Ordering::SeqCst);
}

pub fn notify_usb_change() {
    let h1 = USB_HOTPLUG_EVENT.load(Ordering::SeqCst);
    if h1 != 0 {
        unsafe {
            SetEvent(h1 as HANDLE);
        }
    }
    let h2 = USB_KNOB_EVENT.load(Ordering::SeqCst);
    if h2 != 0 {
        unsafe {
            SetEvent(h2 as HANDLE);
        }
    }
}

/// Prevents Windows invisible System Menu modal loop (GUI_SYSTEMMENUMODE / SC_KEYMENU)
/// triggered by Alt/F10 keys, which deadlocks WebView2 cross-process SendMessage on Windows 11.
/// Also wakes event-driven USB hotplug / knob threads on WM_DEVICECHANGE (lock-free, 0% idle polling).
unsafe extern "system" fn safe_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_SYSCOMMAND && ((wparam as u32) & 0xFFF0) == SC_KEYMENU {
        return 0;
    }
    if msg == WM_DEVICECHANGE
        && (wparam == DBT_DEVNODES_CHANGED
            || wparam == DBT_DEVICEARRIVAL
            || wparam == DBT_DEVICEREMOVECOMPLETE)
    {
        notify_usb_change();
    }
    let orig = ORIG_WNDPROC.load(Ordering::SeqCst);
    if orig != 0 {
        let proc_fn: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
            std::mem::transmute(orig);
        return CallWindowProcW(Some(proc_fn), hwnd, msg, wparam, lparam);
    }
    0
}

fn install_sysmenu_deadlock_guard(app: &tauri::App) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                let prev = SetWindowLongPtrW(
                    hwnd.0 as HWND,
                    GWLP_WNDPROC,
                    safe_wndproc as *const () as isize,
                );
                if prev != 0 {
                    ORIG_WNDPROC.store(prev, Ordering::SeqCst);
                }
            }
        }
    }
}

fn fit_window_to_monitor(app: &tauri::App) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(Some(mon)) = win.current_monitor() {
            let scale = mon.scale_factor();
            let wa = mon.work_area();
            let avail_w = (wa.size.width as f64) / scale;
            let avail_h = (wa.size.height as f64) / scale;
            let min_w = 1040.0_f64.min((avail_w - 16.0).max(800.0));
            let min_h = 640.0_f64.min((avail_h - 16.0).max(520.0));
            let target_w = 1500.0_f64.min((avail_w * 0.95).floor()).max(min_w).min(avail_w);
            let target_h = 1060.0_f64.min((avail_h * 0.94).floor()).max(min_h).min(avail_h);
            if target_w < 1500.0 || target_h < 1060.0 {
                let _ = win.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize {
                    width: min_w,
                    height: min_h,
                })));
                let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize {
                    width: target_w,
                    height: target_h,
                }));
                let pos_x = (wa.position.x as f64) / scale + ((avail_w - target_w) / 2.0).max(0.0);
                let pos_y = (wa.position.y as f64) / scale + ((avail_h - target_h) / 2.0).max(0.0);
                let _ = win.set_position(tauri::Position::Logical(tauri::LogicalPosition {
                    x: pos_x.round(),
                    y: pos_y.round(),
                }));
            }
        }
    }
}

#[tauri::command]
async fn get_system_audio_state() -> Result<Option<(u8, bool)>, String> {
    tauri::async_runtime::spawn_blocking(hid_win::read_windows_master_mute)
        .await
        .map_err(|e| format!("Task join error: {}", e))
}

#[tauri::command]
fn open_hellomasn_contact(channel: String) -> Result<(), String> {
    let url = match channel.as_str() {
        "wa" => return Err("WhatsApp contact is not available yet".to_string()),
        "ig" => "https://instagram.com/hellomasn.ig",
        "tiktok" => "https://tiktok.com/@hellomasn",
        "email" => "mailto:hellomasn.id@gmail.com",
        _ => return Err("Unknown contact channel".to_string()),
    };
    Command::new("cmd")
        .args(["/C", "start", "", url])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .spawn()
        .map_err(|e| format!("Failed to open link: {}", e))?;
    Ok(())
}

#[tauri::command]
async fn hid_list_devices(manager: State<'_, Arc<HidManager>>) -> Result<Vec<HidDeviceInfo>, String> {
    let mgr = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || mgr.list_devices())
        .await
        .map_err(|e| format!("Task join error: {}", e))
}

#[tauri::command]
async fn hid_open_device(
    app: AppHandle,
    manager: State<'_, Arc<HidManager>>,
    id: String,
) -> Result<(), String> {
    let mgr = manager.inner().clone();
    let res = tauri::async_runtime::spawn_blocking(move || mgr.open_device(&app, &id))
        .await
        .map_err(|e| format!("Task join error: {}", e))?;
    if res.is_ok() {
        notify_usb_change();
    }
    res
}

#[tauri::command]
async fn hid_close_device(
    manager: State<'_, Arc<HidManager>>,
    id: String,
) -> Result<(), String> {
    let mgr = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || mgr.close_device(&id))
        .await
        .map_err(|e| format!("Task join error: {}", e))
}

#[tauri::command]
async fn hid_send_report(
    app: AppHandle,
    manager: State<'_, Arc<HidManager>>,
    id: String,
    report_id: u8,
    data: Vec<u8>,
) -> Result<(), String> {
    let mgr = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || mgr.send_report(&app, &id, report_id, &data))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
async fn hid_send_feature_report(
    app: AppHandle,
    manager: State<'_, Arc<HidManager>>,
    id: String,
    report_id: u8,
    data: Vec<u8>,
) -> Result<(), String> {
    let mgr = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        mgr.send_feature_report(&app, &id, report_id, &data)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
async fn hid_receive_feature_report(
    app: AppHandle,
    manager: State<'_, Arc<HidManager>>,
    id: String,
    report_id: u8,
) -> Result<Vec<u8>, String> {
    let mgr = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        mgr.receive_feature_report(&app, &id, report_id)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

fn start_hotplug_monitor(app: AppHandle, manager: Arc<HidManager>, hotplug_ev: isize) {
    thread::spawn(move || {
        let mut prev: HashMap<String, HidDeviceInfo> = manager
            .list_devices()
            .into_iter()
            .map(|d| (d.id.clone(), d))
            .collect();

        loop {
            if hotplug_ev != 0 {
                unsafe {
                    WaitForSingleObject(hotplug_ev as HANDLE, INFINITE_WAIT);
                }
            } else {
                thread::sleep(Duration::from_secs(2));
            }
            // Debounce Windows USB arrival/removal bursts and drain extra queued signal
            thread::sleep(Duration::from_millis(250));
            if hotplug_ev != 0 {
                unsafe {
                    let _ = WaitForSingleObject(hotplug_ev as HANDLE, 0);
                }
            }
            let current_list = manager.list_devices();
            let current: HashMap<String, HidDeviceInfo> = current_list
                .into_iter()
                .map(|d| (d.id.clone(), d))
                .collect();

            for (id, dev) in &current {
                if !prev.contains_key(id) {
                    let _ = app.emit("hid-device-connect", dev);
                }
            }
            for (id, dev) in &prev {
                if !current.contains_key(id) {
                    manager.close_device(id);
                    let _ = app.emit("hid-device-disconnect", dev);
                }
            }
            prev = current;
        }
    });
}

fn run_selftest() {
    let devs = hid_win::enumerate_ajazz_devices();
    let mut handle_probe = serde_json::json!({});
    if let Some(ctrl) = devs.iter().find(|d| {
        d.vendor_id == 0x1A2C
            && d.product_id == 0x6E81
            && d.collections.iter().any(|c| c.usage_page == 0xFF01)
    }) {
        let (write_ok, feat_ok, fw) = hid_win::selftest_open_and_read_firmware(ctrl);
        handle_probe = serde_json::json!({
            "overlappedWriteHandleOk": write_ok,
            "featureHandleOk": feat_ok,
            "firmwareVersion": fw
        });
    }
    let report = serde_json::json!({
        "devices": devs,
        "probe": handle_probe
    });
    let json = serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string());
    if std::fs::write("selftest_output.json", &json).is_err() {
        let fallback = std::env::temp_dir().join("selftest_output.json");
        if std::fs::write(&fallback, &json).is_err() {
            std::process::exit(1);
        }
    }
}

fn main() {
    if std::env::args().any(|a| a == "--selftest") {
        run_selftest();
        return;
    }

    enable_dll_injection_mitigation();
    let recovery_attempt = parse_recovery_attempt();
    if recovery_attempt > 0 {
        // Give previous instance time to release WebView2 UserDataFolder lock cleanly
        thread::sleep(Duration::from_millis(450));
    }

    let manager = Arc::new(HidManager::new());
    let manager_for_setup = manager.clone();

    tauri::Builder::default()
        .manage(manager)
        .setup(move |app| {
            // Create auto-reset Win32 events BEFORE hooking WndProc so WM_DEVICECHANGE never misses signals
            let hotplug_ev = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) as isize };
            let knob_ev = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) as isize };
            USB_HOTPLUG_EVENT.store(hotplug_ev, Ordering::SeqCst);
            USB_KNOB_EVENT.store(knob_ev, Ordering::SeqCst);

            install_sysmenu_deadlock_guard(app);
            fit_window_to_monitor(app);
            start_webview_startup_watchdog(recovery_attempt);
            start_hotplug_monitor(app.handle().clone(), manager_for_setup, hotplug_ev);
            hid_win::spawn_consumer_knob_monitor(app.handle().clone(), knob_ev);
            hid_win::spawn_windows_audio_monitor(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_ui_ready,
            hid_list_devices,
            hid_open_device,
            hid_close_device,
            hid_send_report,
            hid_send_feature_report,
            hid_receive_feature_report,
            get_system_audio_state,
            open_hellomasn_contact
        ])
        .run(tauri::generate_context!())
        .expect("error while running Ajazz AK820 Studio");
}
