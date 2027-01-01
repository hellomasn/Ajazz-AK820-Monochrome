use serde::Serialize;
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter};

use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInterfaces, SetupDiGetClassDevsW,
    SetupDiGetDeviceInterfaceDetailW, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT,
    SP_DEVICE_INTERFACE_DATA,
};
use windows_sys::Win32::Devices::HumanInterfaceDevice::{
    HidD_FreePreparsedData, HidD_GetAttributes, HidD_GetFeature, HidD_GetHidGuid,
    HidD_GetPreparsedData, HidD_GetProductString, HidD_SetFeature, HidP_Feature, HidP_GetCaps,
    HidP_GetValueCaps, HidP_Input, HidP_Output, HIDD_ATTRIBUTES, HIDP_CAPS, HIDP_VALUE_CAPS,
};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_IO_PENDING, GENERIC_READ, GENERIC_WRITE, HANDLE,
    INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING,
};
use windows_sys::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject};
use windows_sys::core::GUID;

const AJAZZ_VENDOR_ID: u16 = 0x1A2C;
const AJAZZ_PRODUCT_ID: u16 = 0x6E81;
const AJAZZ_USAGE_PAGE_CTRL: u16 = 0xFF01;
const AJAZZ_CTRL_REPORT_ID: u8 = 7;
const HID_USAGE_PAGE_CONSUMER: u16 = 0x000C;
const HID_USAGE_CONSUMER_CTRL: u16 = 0x0001;
const HIDP_STATUS_SUCCESS: i32 = 0x0011_0000;
const WRITE_TIMEOUT_MS: u32 = 2000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HidKnobEventPayload {
    action: &'static str,
    usage: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HidReportItem {
    pub report_size: u16,
    pub report_count: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HidReportInfo {
    pub report_id: u8,
    pub items: Vec<HidReportItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HidCollectionInfo {
    pub usage_page: u16,
    pub usage: u16,
    pub input_reports: Vec<HidReportInfo>,
    pub output_reports: Vec<HidReportInfo>,
    pub feature_reports: Vec<HidReportInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HidDeviceInfo {
    pub id: String,
    pub vendor_id: u16,
    pub product_id: u16,
    pub product_name: String,
    pub collections: Vec<HidCollectionInfo>,
    pub opened: bool,
    #[serde(skip)]
    pub path_wide: Vec<u16>,
    #[serde(skip)]
    pub in_len: usize,
    #[serde(skip)]
    pub out_len: usize,
    #[serde(skip)]
    pub feat_len: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HidInputReportPayload {
    id: String,
    report_id: u8,
    data: Vec<u8>,
}

struct SendHandle(HANDLE);
unsafe impl Send for SendHandle {}
unsafe impl Sync for SendHandle {}

/// Per-device I/O handles protected by their own Mutex so global device map
/// NEVER deadlocks hotplug checks or UI thread during slow USB writes.
struct IoHandles {
    /// Opened with FILE_FLAG_OVERLAPPED for timed non-blocking WriteFile
    write_handle: SendHandle,
    /// Opened synchronously specifically for HidD_GetFeature / HidD_SetFeature
    feature_handle: SendHandle,
    out_len: usize,
    feat_len: usize,
    closed: bool,
}

impl IoHandles {
    fn close(&mut self) {
        self.closed = true;
        if !self.write_handle.0.is_null() && self.write_handle.0 != INVALID_HANDLE_VALUE {
            unsafe {
                CancelIoEx(self.write_handle.0, null());
                CloseHandle(self.write_handle.0);
            }
            self.write_handle.0 = INVALID_HANDLE_VALUE;
        }
        if !self.feature_handle.0.is_null() && self.feature_handle.0 != INVALID_HANDLE_VALUE {
            unsafe {
                CloseHandle(self.feature_handle.0);
            }
            self.feature_handle.0 = INVALID_HANDLE_VALUE;
        }
    }
}

impl Drop for IoHandles {
    fn drop(&mut self) {
        self.close();
    }
}

struct OpenHidDevice {
    io: Arc<Mutex<IoHandles>>,
    stop_flag: Arc<AtomicBool>,
    read_handle_raw: usize,
    read_thread: Option<thread::JoinHandle<()>>,
}

impl OpenHidDevice {
    fn close_all(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if self.read_handle_raw != 0 {
            unsafe {
                CancelIoEx(self.read_handle_raw as HANDLE, null());
            }
        }
        if let Some(jh) = self.read_thread.take() {
            let _ = jh.join();
        }
        if self.read_handle_raw != 0 {
            unsafe {
                CloseHandle(self.read_handle_raw as HANDLE);
            }
            self.read_handle_raw = 0;
        }
        if let Ok(mut io) = self.io.lock() {
            io.close();
        }
    }
}

impl Drop for OpenHidDevice {
    fn drop(&mut self) {
        self.close_all();
    }
}

pub struct HidManager {
    open_op_lock: Mutex<()>,
    open_devices: Mutex<HashMap<String, OpenHidDevice>>,
    known_devices: Mutex<HashMap<String, HidDeviceInfo>>,
}

impl HidManager {
    pub fn new() -> Self {
        Self {
            open_op_lock: Mutex::new(()),
            open_devices: Mutex::new(HashMap::new()),
            known_devices: Mutex::new(HashMap::new()),
        }
    }

    pub fn list_devices(&self) -> Vec<HidDeviceInfo> {
        let mut devs = enumerate_ajazz_devices();
        let open_guard = self.open_devices.lock().unwrap_or_else(|e| e.into_inner());
        let mut known_guard = self.known_devices.lock().unwrap_or_else(|e| e.into_inner());
        known_guard.clear();
        for d in &mut devs {
            d.opened = open_guard.contains_key(&d.id);
            known_guard.insert(d.id.clone(), d.clone());
        }
        devs
    }

    pub fn open_device(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let _op_guard = self.open_op_lock.lock().unwrap_or_else(|e| e.into_inner());
        {
            let open_guard = self.open_devices.lock().unwrap_or_else(|e| e.into_inner());
            if open_guard.contains_key(id) {
                return Ok(());
            }
        }

        let info = {
            let guard = self.known_devices.lock().unwrap_or_else(|e| e.into_inner());
            guard.get(id).cloned()
        }
        .or_else(|| {
            let fresh = self.list_devices();
            fresh.into_iter().find(|d| d.id == id)
        })
        .ok_or_else(|| format!("HID device not found: {}", id))?;

        if info.vendor_id != AJAZZ_VENDOR_ID
            || info.product_id != AJAZZ_PRODUCT_ID
            || !info.collections.iter().any(|c| c.usage_page == AJAZZ_USAGE_PAGE_CTRL)
            || info.out_len == 0
        {
            return Err("Refused to open non-AK820 control HID interface".to_string());
        }

        // Open write handle WITH FILE_FLAG_OVERLAPPED so writes have strict timeout
        // and can NEVER deadlock kernel I/O or UI thread.
        let write_h = unsafe {
            CreateFileW(
                info.path_wide.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED,
                null_mut(),
            )
        };
        if write_h == INVALID_HANDLE_VALUE || write_h.is_null() {
            let err = unsafe { GetLastError() };
            return Err(format!("CreateFileW failed for write handle (err={})", err));
        }

        // Open separate synchronous handle for HidD_GetFeature / HidD_SetFeature
        let feat_h = unsafe {
            CreateFileW(
                info.path_wide.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                null(),
                OPEN_EXISTING,
                0,
                null_mut(),
            )
        };
        if feat_h == INVALID_HANDLE_VALUE || feat_h.is_null() {
            let err = unsafe { GetLastError() };
            unsafe { CloseHandle(write_h); }
            return Err(format!("CreateFileW failed for feature handle (err={})", err));
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let mut read_handle_raw: usize = 0;
        let mut read_thread: Option<thread::JoinHandle<()>> = None;

        if info.in_len > 0 {
            let read_h = unsafe {
                CreateFileW(
                    info.path_wide.as_ptr(),
                    GENERIC_READ,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED,
                    null_mut(),
                )
            };
            if read_h != INVALID_HANDLE_VALUE && !read_h.is_null() {
                read_handle_raw = read_h as usize;
                let stop_clone = stop_flag.clone();
                let app_clone = app.clone();
                let id_clone = id.to_string();
                let in_len = info.in_len;

                read_thread = Some(thread::spawn(move || {
                    let h = read_handle_raw as HANDLE;
                    let ev = unsafe { CreateEventW(null(), 1, 0, null()) };
                    if ev.is_null() {
                        return;
                    }
                    let mut buf = vec![0u8; in_len];
                    while !stop_clone.load(Ordering::SeqCst) {
                        let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
                        ov.hEvent = ev;
                        let mut bytes_read: u32 = 0;
                        let ok = unsafe {
                            ReadFile(
                                h,
                                buf.as_mut_ptr(),
                                in_len as u32,
                                &mut bytes_read,
                                &mut ov,
                            )
                        };
                        if ok == 0 {
                            let err = unsafe { GetLastError() };
                            if err == ERROR_IO_PENDING {
                                loop {
                                    if stop_clone.load(Ordering::SeqCst) {
                                        unsafe {
                                            CancelIoEx(h, &ov);
                                            let _ = GetOverlappedResult(h, &ov, &mut bytes_read, 1);
                                        }
                                        bytes_read = 0;
                                        break;
                                    }
                                    let wait = unsafe { WaitForSingleObject(ev, 200) };
                                    if wait == WAIT_OBJECT_0 {
                                        let gor = unsafe {
                                            GetOverlappedResult(h, &ov, &mut bytes_read, 0)
                                        };
                                        if gor == 0 {
                                            bytes_read = 0;
                                        }
                                        break;
                                    }
                                }
                            } else {
                                break;
                            }
                        }
                        if stop_clone.load(Ordering::SeqCst) {
                            break;
                        }
                        if bytes_read > 0 {
                            let report_id = buf[0];
                            let payload = if bytes_read > 1 {
                                buf[1..bytes_read as usize].to_vec()
                            } else {
                                Vec::new()
                            };
                            let _ = app_clone.emit(
                                "hid-input-report",
                                HidInputReportPayload {
                                    id: id_clone.clone(),
                                    report_id,
                                    data: payload,
                                },
                            );
                        }
                    }
                    unsafe {
                        CloseHandle(ev);
                    }
                }));
            }
        }

        let io = Arc::new(Mutex::new(IoHandles {
            write_handle: SendHandle(write_h),
            feature_handle: SendHandle(feat_h),
            out_len: info.out_len,
            feat_len: info.feat_len,
            closed: false,
        }));

        let mut open_guard = self.open_devices.lock().unwrap_or_else(|e| e.into_inner());
        open_guard.insert(
            id.to_string(),
            OpenHidDevice {
                io,
                stop_flag,
                read_handle_raw,
                read_thread,
            },
        );
        Ok(())
    }

    pub fn close_device(&self, id: &str) {
        let removed = {
            let mut open_guard = self.open_devices.lock().unwrap_or_else(|e| e.into_inner());
            open_guard.remove(id)
        };
        if let Some(mut dev) = removed {
            dev.close_all();
        }
    }

    fn get_io_arc(&self, app: &AppHandle, id: &str) -> Result<Arc<Mutex<IoHandles>>, String> {
        {
            let guard = self.open_devices.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(dev) = guard.get(id) {
                return Ok(dev.io.clone());
            }
        }
        self.open_device(app, id)?;
        let guard = self.open_devices.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(id)
            .map(|d| d.io.clone())
            .ok_or_else(|| format!("Device not open: {}", id))
    }

    /// Overlapped WriteFile with strict 2000ms timeout + CancelIoEx cleanup.
    /// Does NOT hold the global open_devices lock during USB transfer!
    pub fn send_report(&self, app: &AppHandle, id: &str, report_id: u8, data: &[u8]) -> Result<(), String> {
        let io_arc = self.get_io_arc(app, id)?;
        let io = io_arc.lock().map_err(|_| "HID write lock poisoned".to_string())?;
        if io.closed || io.write_handle.0.is_null() || io.write_handle.0 == INVALID_HANDLE_VALUE {
            return Err("HID device closed".to_string());
        }
        if io.out_len == 0 {
            return Err("Device does not support output reports".to_string());
        }
        if report_id != AJAZZ_CTRL_REPORT_ID {
            return Err(format!("Unsupported HID output report ID: {}", report_id));
        }
        let max_payload = io.out_len.saturating_sub(1);
        if data.is_empty() || data.len() > max_payload {
            return Err(format!(
                "Invalid HID output payload length: {} (expected 1..={})",
                data.len(),
                max_payload
            ));
        }

        let mut buf = vec![0u8; io.out_len];
        buf[0] = report_id;
        buf[1..1 + data.len()].copy_from_slice(data);

        let ev = unsafe { CreateEventW(null(), 1, 0, null()) };
        if ev.is_null() {
            return Err("CreateEventW failed".to_string());
        }

        let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
        ov.hEvent = ev;
        let mut written: u32 = 0;

        let ok = unsafe {
            WriteFile(
                io.write_handle.0,
                buf.as_ptr(),
                buf.len() as u32,
                null_mut(),
                &mut ov,
            )
        };

        let result = if ok != 0 {
            Ok(())
        } else {
            let err = unsafe { GetLastError() };
            if err == ERROR_IO_PENDING {
                let wait = unsafe { WaitForSingleObject(ev, WRITE_TIMEOUT_MS) };
                if wait == WAIT_OBJECT_0 {
                    let gor = unsafe { GetOverlappedResult(io.write_handle.0, &ov, &mut written, 0) };
                    if gor != 0 {
                        Ok(())
                    } else {
                        let gerr = unsafe { GetLastError() };
                        Err(format!("WriteFile overlapped failed (err={})", gerr))
                    }
                } else {
                    // Hard timeout: cancel pending IRP cleanly so buffer isn't referenced after return
                    unsafe {
                        CancelIoEx(io.write_handle.0, &ov);
                        let _ = WaitForSingleObject(ev, 500);
                        let _ = GetOverlappedResult(io.write_handle.0, &ov, &mut written, 1);
                    }
                    Err("USB_WRITE_TIMEOUT".to_string())
                }
            } else {
                Err(format!("WriteFile failed (err={})", err))
            }
        };

        unsafe {
            CloseHandle(ev);
        }
        result
    }

    pub fn send_feature_report(&self, app: &AppHandle, id: &str, report_id: u8, data: &[u8]) -> Result<(), String> {
        let io_arc = self.get_io_arc(app, id)?;
        let io = io_arc.lock().map_err(|_| "HID lock poisoned".to_string())?;
        if io.closed || io.feature_handle.0.is_null() || io.feature_handle.0 == INVALID_HANDLE_VALUE {
            return Err("HID device closed".to_string());
        }
        if io.feat_len == 0 {
            return Err("Device does not support feature reports".to_string());
        }
        if report_id != AJAZZ_CTRL_REPORT_ID {
            return Err(format!("Unsupported HID feature report ID: {}", report_id));
        }
        let max_payload = io.feat_len.saturating_sub(1);
        if data.len() > max_payload {
            return Err(format!(
                "Invalid HID feature payload length: {} (max {})",
                data.len(),
                max_payload
            ));
        }
        let mut buf = vec![0u8; io.feat_len];
        buf[0] = report_id;
        if !data.is_empty() {
            buf[1..1 + data.len()].copy_from_slice(data);
        }
        let ok = unsafe {
            HidD_SetFeature(
                io.feature_handle.0,
                buf.as_ptr() as *const c_void,
                buf.len() as u32,
            )
        };
        if ok == 0 {
            let err = unsafe { GetLastError() };
            return Err(format!("HidD_SetFeature failed (err={})", err));
        }
        Ok(())
    }

    pub fn receive_feature_report(&self, app: &AppHandle, id: &str, report_id: u8) -> Result<Vec<u8>, String> {
        let io_arc = self.get_io_arc(app, id)?;
        let io = io_arc.lock().map_err(|_| "HID lock poisoned".to_string())?;
        if io.closed || io.feature_handle.0.is_null() || io.feature_handle.0 == INVALID_HANDLE_VALUE {
            return Err("HID device closed".to_string());
        }
        if io.feat_len == 0 {
            return Err("Device does not support feature reports".to_string());
        }
        if report_id != AJAZZ_CTRL_REPORT_ID {
            return Err(format!("Unsupported HID feature report ID: {}", report_id));
        }
        let mut buf = vec![0u8; io.feat_len];
        buf[0] = report_id;
        let ok = unsafe {
            HidD_GetFeature(
                io.feature_handle.0,
                buf.as_mut_ptr() as *mut c_void,
                buf.len() as u32,
            )
        };
        if ok == 0 {
            let err = unsafe { GetLastError() };
            return Err(format!("HidD_GetFeature failed (err={})", err));
        }
        if report_id != 0 {
            Ok(buf)
        } else if buf.len() > 1 {
            Ok(buf[1..].to_vec())
        } else {
            Ok(Vec::new())
        }
    }
}

/// Standalone live handle & feature-report verification for --selftest (read-only, zero writes)
pub fn selftest_open_and_read_firmware(dev: &HidDeviceInfo) -> (bool, bool, String) {
    unsafe {
        let wh = CreateFileW(
            dev.path_wide.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            null(),
            OPEN_EXISTING,
            FILE_FLAG_OVERLAPPED,
            null_mut(),
        );
        let write_ok = wh != INVALID_HANDLE_VALUE && !wh.is_null();

        let fh = CreateFileW(
            dev.path_wide.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            null(),
            OPEN_EXISTING,
            0,
            null_mut(),
        );
        let feat_ok = fh != INVALID_HANDLE_VALUE && !fh.is_null();

        let mut fw = String::new();
        if feat_ok && dev.feat_len >= 4 {
            let mut buf = vec![0u8; dev.feat_len];
            buf[0] = 7;
            if HidD_GetFeature(fh, buf.as_mut_ptr() as *mut c_void, buf.len() as u32) != 0 {
                let off = if buf[0] == 7 { 1 } else { 0 };
                if buf.len() >= off + 2 {
                    let v = ((buf[off] as u16) << 8) | (buf[off + 1] as u16);
                    if v > 0 {
                        fw = v.to_string();
                    }
                }
            }
        }

        if write_ok { CloseHandle(wh); }
        if feat_ok { CloseHandle(fh); }
        (write_ok, feat_ok, fw)
    }
}

fn read_value_caps(ppd: isize, report_type: i32, count: u16, fallback_len: usize) -> Vec<HidReportInfo> {
    let mut reports: Vec<HidReportInfo> = Vec::new();
    if count > 0 {
        let mut caps_vec: Vec<HIDP_VALUE_CAPS> = vec![unsafe { std::mem::zeroed() }; count as usize];
        let mut n = count;
        let status = unsafe { HidP_GetValueCaps(report_type, caps_vec.as_mut_ptr(), &mut n, ppd) };
        if status == HIDP_STATUS_SUCCESS {
            for vc in caps_vec.into_iter().take(n as usize) {
                let item = HidReportItem {
                    report_size: vc.BitSize,
                    report_count: vc.ReportCount,
                };
                if let Some(existing) = reports.iter_mut().find(|r| r.report_id == vc.ReportID) {
                    existing.items.push(item);
                } else {
                    reports.push(HidReportInfo {
                        report_id: vc.ReportID,
                        items: vec![item],
                    });
                }
            }
        }
    }
    if reports.is_empty() && fallback_len > 1 {
        reports.push(HidReportInfo {
            report_id: 0,
            items: vec![HidReportItem {
                report_size: 8,
                report_count: (fallback_len - 1) as u16,
            }],
        });
    }
    reports
}

pub fn enumerate_ajazz_devices() -> Vec<HidDeviceInfo> {
    let mut out = Vec::new();
    unsafe {
        let mut hid_guid = std::mem::zeroed();
        HidD_GetHidGuid(&mut hid_guid);

        let hdev = SetupDiGetClassDevsW(
            &hid_guid,
            null(),
            null_mut(),
            DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
        );
        if hdev == -1 || hdev == 0 {
            return out;
        }

        let mut idx: u32 = 0;
        loop {
            let mut did: SP_DEVICE_INTERFACE_DATA = std::mem::zeroed();
            did.cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DATA>() as u32;
            if SetupDiEnumDeviceInterfaces(hdev, null(), &hid_guid, idx, &mut did) == 0 {
                break;
            }
            idx += 1;

            let mut req_size: u32 = 0;
            SetupDiGetDeviceInterfaceDetailW(
                hdev,
                &did,
                null_mut(),
                0,
                &mut req_size,
                null_mut(),
            );
            if req_size < 8 {
                continue;
            }

            let mut detail_words = vec![0u32; (req_size as usize + 3) / 4];
            let detail_buf = std::slice::from_raw_parts_mut(
                detail_words.as_mut_ptr() as *mut u8,
                req_size as usize,
            );
            let cb_size: u32 = if cfg!(target_pointer_width = "64") { 8 } else { 6 };
            detail_buf[0..4].copy_from_slice(&cb_size.to_le_bytes());

            if SetupDiGetDeviceInterfaceDetailW(
                hdev,
                &did,
                detail_buf.as_mut_ptr() as *mut _,
                req_size,
                null_mut(),
                null_mut(),
            ) == 0
            {
                continue;
            }

            let mut path_wide: Vec<u16> = Vec::new();
            let mut pos = 4usize;
            while pos + 1 < detail_buf.len() {
                let ch = u16::from_le_bytes([detail_buf[pos], detail_buf[pos + 1]]);
                path_wide.push(ch);
                pos += 2;
                if ch == 0 {
                    break;
                }
            }
            if path_wide.last() != Some(&0) {
                path_wide.push(0);
            }
            let path_str = String::from_utf16_lossy(&path_wide[..path_wide.len().saturating_sub(1)]);
            let lower = path_str.to_ascii_lowercase();
            if !lower.contains("vid_1a2c") || !lower.contains("pid_6e81") {
                continue;
            }

            let h = CreateFileW(
                path_wide.as_ptr(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                null(),
                OPEN_EXISTING,
                0,
                null_mut(),
            );
            if h == INVALID_HANDLE_VALUE || h.is_null() {
                continue;
            }

            let mut attrs: HIDD_ATTRIBUTES = std::mem::zeroed();
            attrs.Size = std::mem::size_of::<HIDD_ATTRIBUTES>() as u32;
            if HidD_GetAttributes(h, &mut attrs) == 0
                || attrs.VendorID != AJAZZ_VENDOR_ID
                || attrs.ProductID != AJAZZ_PRODUCT_ID
            {
                CloseHandle(h);
                continue;
            }

            let mut prod_wide = [0u16; 128];
            let product_name = if HidD_GetProductString(
                h,
                prod_wide.as_mut_ptr() as *mut c_void,
                (prod_wide.len() * 2) as u32,
            ) != 0
            {
                let nul = prod_wide.iter().position(|&c| c == 0).unwrap_or(prod_wide.len());
                String::from_utf16_lossy(&prod_wide[..nul])
            } else {
                "AK820".to_string()
            };

            let mut ppd: isize = 0;
            if HidD_GetPreparsedData(h, &mut ppd) != 0 && ppd != 0 {
                let mut caps: HIDP_CAPS = std::mem::zeroed();
                if HidP_GetCaps(ppd, &mut caps) == HIDP_STATUS_SUCCESS {
                    if caps.UsagePage >= 0xFF00 {
                        let in_len = caps.InputReportByteLength as usize;
                        let out_len = caps.OutputReportByteLength as usize;
                        let feat_len = caps.FeatureReportByteLength as usize;

                        let input_reports =
                            read_value_caps(ppd, HidP_Input, caps.NumberInputValueCaps, in_len);
                        let output_reports =
                            read_value_caps(ppd, HidP_Output, caps.NumberOutputValueCaps, out_len);
                        let feature_reports =
                            read_value_caps(ppd, HidP_Feature, caps.NumberFeatureValueCaps, feat_len);

                        out.push(HidDeviceInfo {
                            id: lower,
                            vendor_id: attrs.VendorID,
                            product_id: attrs.ProductID,
                            product_name,
                            collections: vec![HidCollectionInfo {
                                usage_page: caps.UsagePage,
                                usage: caps.Usage,
                                input_reports,
                                output_reports,
                                feature_reports,
                            }],
                            opened: false,
                            path_wide,
                            in_len,
                            out_len,
                            feat_len,
                        });
                    }
                }
                HidD_FreePreparsedData(ppd);
            }
            CloseHandle(h);
        }

        SetupDiDestroyDeviceInfoList(hdev);
    }
    out
}

/// Finds Ajazz AK820 Consumer Control HID collection (COL01: UsagePage 0x000C, Usage 0x0001).
fn find_ajazz_consumer_control() -> Option<(Vec<u16>, usize)> {
    unsafe {
        let mut hid_guid = std::mem::zeroed();
        HidD_GetHidGuid(&mut hid_guid);

        let hdev = SetupDiGetClassDevsW(
            &hid_guid,
            null(),
            null_mut(),
            DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
        );
        if hdev == -1 || hdev == 0 {
            return None;
        }

        let mut found: Option<(Vec<u16>, usize)> = None;
        let mut idx: u32 = 0;
        loop {
            let mut did: SP_DEVICE_INTERFACE_DATA = std::mem::zeroed();
            did.cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DATA>() as u32;
            if SetupDiEnumDeviceInterfaces(hdev, null(), &hid_guid, idx, &mut did) == 0 {
                break;
            }
            idx += 1;

            let mut req_size: u32 = 0;
            SetupDiGetDeviceInterfaceDetailW(
                hdev,
                &did,
                null_mut(),
                0,
                &mut req_size,
                null_mut(),
            );
            if req_size < 8 {
                continue;
            }

            let mut detail_words = vec![0u32; (req_size as usize + 3) / 4];
            let detail_buf = std::slice::from_raw_parts_mut(
                detail_words.as_mut_ptr() as *mut u8,
                req_size as usize,
            );
            let cb_size: u32 = if cfg!(target_pointer_width = "64") { 8 } else { 6 };
            detail_buf[0..4].copy_from_slice(&cb_size.to_le_bytes());

            if SetupDiGetDeviceInterfaceDetailW(
                hdev,
                &did,
                detail_buf.as_mut_ptr() as *mut _,
                req_size,
                null_mut(),
                null_mut(),
            ) == 0
            {
                continue;
            }

            let mut path_wide: Vec<u16> = Vec::new();
            let mut pos = 4usize;
            while pos + 1 < detail_buf.len() {
                let ch = u16::from_le_bytes([detail_buf[pos], detail_buf[pos + 1]]);
                path_wide.push(ch);
                pos += 2;
                if ch == 0 {
                    break;
                }
            }
            if path_wide.last() != Some(&0) {
                path_wide.push(0);
            }
            let path_str = String::from_utf16_lossy(&path_wide[..path_wide.len().saturating_sub(1)]);
            let lower = path_str.to_ascii_lowercase();
            if !lower.contains("vid_1a2c") {
                continue;
            }

            let h = CreateFileW(
                path_wide.as_ptr(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                null(),
                OPEN_EXISTING,
                0,
                null_mut(),
            );
            if h == INVALID_HANDLE_VALUE || h.is_null() {
                continue;
            }

            let mut attrs: HIDD_ATTRIBUTES = std::mem::zeroed();
            attrs.Size = std::mem::size_of::<HIDD_ATTRIBUTES>() as u32;
            if HidD_GetAttributes(h, &mut attrs) != 0
                && attrs.VendorID == AJAZZ_VENDOR_ID
                && attrs.ProductID == AJAZZ_PRODUCT_ID
            {
                let mut ppd: isize = 0;
                if HidD_GetPreparsedData(h, &mut ppd) != 0 && ppd != 0 {
                    let mut caps: HIDP_CAPS = std::mem::zeroed();
                    if HidP_GetCaps(ppd, &mut caps) == HIDP_STATUS_SUCCESS
                        && caps.UsagePage == HID_USAGE_PAGE_CONSUMER
                        && caps.Usage == HID_USAGE_CONSUMER_CTRL
                        && caps.InputReportByteLength >= 3
                    {
                        found = Some((path_wide, caps.InputReportByteLength as usize));
                    }
                    HidD_FreePreparsedData(ppd);
                }
            }
            CloseHandle(h);
            if found.is_some() {
                break;
            }
        }

        SetupDiDestroyDeviceInfoList(hdev);
        found
    }
}

/// Strictly read-only Overlapped HID listener for the AK820 rotary volume knob.
/// Opens Consumer Control (COL01) with GENERIC_READ only so Windows volume control is never disrupted.
/// When unplugged, sleeps on `wake_ev` (WM_DEVICECHANGE / manual refresh) for 0% idle polling.
pub fn spawn_consumer_knob_monitor(app: AppHandle, wake_ev: isize) {
    thread::spawn(move || {
        let wait_for_wake = || {
            if wake_ev != 0 {
                unsafe {
                    WaitForSingleObject(wake_ev as HANDLE, 0xFFFF_FFFF);
                }
                thread::sleep(std::time::Duration::from_millis(250));
                unsafe {
                    let _ = WaitForSingleObject(wake_ev as HANDLE, 0);
                }
            } else {
                thread::sleep(std::time::Duration::from_secs(2));
            }
        };

        loop {
            let Some((path_wide, in_len)) = find_ajazz_consumer_control() else {
                wait_for_wake();
                continue;
            };

            let read_h = unsafe {
                CreateFileW(
                    path_wide.as_ptr(),
                    GENERIC_READ,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED,
                    null_mut(),
                )
            };
            if read_h == INVALID_HANDLE_VALUE || read_h.is_null() {
                wait_for_wake();
                continue;
            }

            let ev = unsafe { CreateEventW(null(), 1, 0, null()) };
            if ev.is_null() {
                unsafe { CloseHandle(read_h); }
                wait_for_wake();
                continue;
            }

            let mut buf = vec![0u8; in_len];
            let mut prev_usage: u16 = 0;

            loop {
                let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
                ov.hEvent = ev;
                let mut bytes_read: u32 = 0;
                let ok = unsafe {
                    ReadFile(
                        read_h,
                        buf.as_mut_ptr(),
                        in_len as u32,
                        &mut bytes_read,
                        &mut ov,
                    )
                };
                if ok == 0 {
                    let err = unsafe { GetLastError() };
                    if err == ERROR_IO_PENDING {
                        let wait = unsafe { WaitForSingleObject(ev, 0xFFFF_FFFF) };
                        if wait == WAIT_OBJECT_0 {
                            let gor = unsafe {
                                GetOverlappedResult(read_h, &ov, &mut bytes_read, 0)
                            };
                            if gor == 0 {
                                break;
                            }
                        } else {
                            unsafe {
                                CancelIoEx(read_h, &ov);
                                let _ = GetOverlappedResult(read_h, &ov, &mut bytes_read, 1);
                            }
                            break;
                        }
                    } else {
                        break;
                    }
                }

                if bytes_read >= 3 {
                    let usage = u16::from_le_bytes([buf[1], buf[2]]);
                    match usage {
                        0x00E9 => {
                            let _ = app.emit(
                                "hid-knob-event",
                                HidKnobEventPayload { action: "cw", usage },
                            );
                        }
                        0x00EA => {
                            let _ = app.emit(
                                "hid-knob-event",
                                HidKnobEventPayload { action: "ccw", usage },
                            );
                        }
                        0x00E2 => {
                            if prev_usage != 0x00E2 {
                                let _ = app.emit(
                                    "hid-knob-event",
                                    HidKnobEventPayload { action: "press", usage },
                                );
                            }
                        }
                        0x0000 => {
                            if prev_usage == 0x00E2 {
                                let _ = app.emit(
                                    "hid-knob-event",
                                    HidKnobEventPayload { action: "release", usage: 0 },
                                );
                            }
                        }
                        _ => {}
                    }
                    prev_usage = usage;
                }
            }

            if prev_usage == 0x00E2 {
                let _ = app.emit(
                    "hid-knob-event",
                    HidKnobEventPayload { action: "release", usage: 0 },
                );
            }
            unsafe {
                CloseHandle(ev);
                CloseHandle(read_h);
            }
            thread::sleep(std::time::Duration::from_millis(1200));
        }
    });
}

/// Minimal read-only Windows CoreAudio COM reader for Master Volume (0..100) & Mute state.
pub fn read_windows_master_mute() -> Option<(u8, bool)> {
    const CLSID_MM_DEVICE_ENUMERATOR: GUID = GUID {
        data1: 0xBCDE_0395,
        data2: 0xE52F,
        data3: 0x467C,
        data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
    };
    const IID_IMM_DEVICE_ENUMERATOR: GUID = GUID {
        data1: 0xA956_64D2,
        data2: 0x9614,
        data3: 0x4F35,
        data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
    };
    const IID_IAUDIO_ENDPOINT_VOLUME: GUID = GUID {
        data1: 0x5CDF_2C82,
        data2: 0x841E,
        data3: 0x4546,
        data4: [0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A],
    };

    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
    type GetDefaultEpFn = unsafe extern "system" fn(*mut c_void, i32, i32, *mut *mut c_void) -> i32;
    type ActivateFn = unsafe extern "system" fn(*mut c_void, *const GUID, u32, *const c_void, *mut *mut c_void) -> i32;
    type GetVolScalarFn = unsafe extern "system" fn(*mut c_void, *mut f32) -> i32;
    type GetMuteFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;

    unsafe {
        unsafe fn com_release(ptr: *mut c_void) {
            if !ptr.is_null() {
                let vtbl = *(ptr as *const *const usize);
                let release: ReleaseFn = std::mem::transmute(*vtbl.add(2));
                release(ptr);
            }
        }

        let hr_init = CoInitializeEx(null(), COINIT_MULTITHREADED as u32);
        let should_uninit = hr_init == 0 || hr_init == 1; // S_OK or S_FALSE

        let mut enum_ptr: *mut c_void = null_mut();
        let hr = CoCreateInstance(
            &CLSID_MM_DEVICE_ENUMERATOR,
            null_mut(),
            CLSCTX_ALL,
            &IID_IMM_DEVICE_ENUMERATOR,
            &mut enum_ptr,
        );
        if hr < 0 || enum_ptr.is_null() {
            if should_uninit { CoUninitialize(); }
            return None;
        }

        let mut dev_ptr: *mut c_void = null_mut();
        let enum_vtbl = *(enum_ptr as *const *const usize);
        let get_def_ep: GetDefaultEpFn = std::mem::transmute(*enum_vtbl.add(4));
        let hr_dev = get_def_ep(enum_ptr, 0, 0, &mut dev_ptr);
        if hr_dev < 0 || dev_ptr.is_null() {
            com_release(enum_ptr);
            if should_uninit { CoUninitialize(); }
            return None;
        }

        let mut ep_ptr: *mut c_void = null_mut();
        let dev_vtbl = *(dev_ptr as *const *const usize);
        let activate: ActivateFn = std::mem::transmute(*dev_vtbl.add(3));
        let hr_ep = activate(dev_ptr, &IID_IAUDIO_ENDPOINT_VOLUME, CLSCTX_ALL, null(), &mut ep_ptr);
        if hr_ep < 0 || ep_ptr.is_null() {
            com_release(dev_ptr);
            com_release(enum_ptr);
            if should_uninit { CoUninitialize(); }
            return None;
        }

        let ep_vtbl = *(ep_ptr as *const *const usize);
        let get_vol: GetVolScalarFn = std::mem::transmute(*ep_vtbl.add(9));
        let get_mute: GetMuteFn = std::mem::transmute(*ep_vtbl.add(15));
        let mut vol: f32 = 0.0;
        let mut muted: i32 = 0;
        let hr_v = get_vol(ep_ptr, &mut vol);
        let hr_m = get_mute(ep_ptr, &mut muted);

        com_release(ep_ptr);
        com_release(dev_ptr);
        com_release(enum_ptr);
        if should_uninit { CoUninitialize(); }

        if hr_v >= 0 && hr_m >= 0 {
            Some(((vol.clamp(0.0, 1.0) * 100.0).round() as u8, muted != 0))
        } else {
            None
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowsAudioPayload {
    volume: u8,
    muted: bool,
}

/// Zero-polling real-time Windows CoreAudio volume & mute monitor using
/// IAudioEndpointVolumeCallback + IMMNotificationClient (auto-rebinds on default device change).
pub fn spawn_windows_audio_monitor(app: AppHandle) {
    const CLSID_MM_DEVICE_ENUMERATOR: GUID = GUID {
        data1: 0xBCDE_0395,
        data2: 0xE52F,
        data3: 0x467C,
        data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
    };
    const IID_IMM_DEVICE_ENUMERATOR: GUID = GUID {
        data1: 0xA956_64D2,
        data2: 0x9614,
        data3: 0x4F35,
        data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
    };
    const IID_IAUDIO_ENDPOINT_VOLUME: GUID = GUID {
        data1: 0x5CDF_2C82,
        data2: 0x841E,
        data3: 0x4546,
        data4: [0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A],
    };
    const IID_IUNKNOWN: GUID = GUID {
        data1: 0x0000_0000,
        data2: 0x0000,
        data3: 0x0000,
        data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
    };
    const IID_IAUDIO_ENDPOINT_VOLUME_CALLBACK: GUID = GUID {
        data1: 0x6578_04FA,
        data2: 0xD6AD,
        data3: 0x4496,
        data4: [0x8A, 0x60, 0x35, 0x27, 0x52, 0xAF, 0x4F, 0x89],
    };
    const IID_IMM_NOTIFICATION_CLIENT: GUID = GUID {
        data1: 0x7991_EEC9,
        data2: 0x7E89,
        data3: 0x4D85,
        data4: [0x83, 0x90, 0x6C, 0x70, 0x3C, 0xEC, 0x60, 0xC0],
    };

    const S_OK: i32 = 0;
    const E_NOINTERFACE: i32 = 0x8000_4002u32 as i32;

    fn guid_eq(a: &GUID, b: &GUID) -> bool {
        a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
    }

    #[repr(C)]
    struct AudioVolumeNotificationData {
        guid_event_context: GUID,
        b_muted: i32,
        f_master_volume: f32,
        n_channels: u32,
        af_channel_volumes: [f32; 1],
    }

    #[repr(C)]
    struct VolumeCallbackVtbl {
        query_interface: unsafe extern "system" fn(*mut VolumeCallbackObj, *const GUID, *mut *mut c_void) -> i32,
        add_ref: unsafe extern "system" fn(*mut VolumeCallbackObj) -> u32,
        release: unsafe extern "system" fn(*mut VolumeCallbackObj) -> u32,
        on_notify: unsafe extern "system" fn(*mut VolumeCallbackObj, *const AudioVolumeNotificationData) -> i32,
    }

    #[repr(C)]
    struct VolumeCallbackObj {
        vtbl: *const VolumeCallbackVtbl,
        ref_count: AtomicU32,
        app: AppHandle,
    }

    unsafe extern "system" fn vol_qi(
        this: *mut VolumeCallbackObj,
        riid: *const GUID,
        ppv: *mut *mut c_void,
    ) -> i32 {
        if ppv.is_null() {
            return 0x8000_4003u32 as i32; // E_POINTER
        }
        if !riid.is_null() && (guid_eq(&*riid, &IID_IUNKNOWN) || guid_eq(&*riid, &IID_IAUDIO_ENDPOINT_VOLUME_CALLBACK)) {
            vol_add_ref(this);
            *ppv = this as *mut c_void;
            return S_OK;
        }
        *ppv = null_mut();
        E_NOINTERFACE
    }

    unsafe extern "system" fn vol_add_ref(this: *mut VolumeCallbackObj) -> u32 {
        (*this).ref_count.fetch_add(1, Ordering::SeqCst) + 1
    }

    unsafe extern "system" fn vol_release(this: *mut VolumeCallbackObj) -> u32 {
        let prev = (*this).ref_count.fetch_sub(1, Ordering::SeqCst);
        if prev == 1 {
            drop(Box::from_raw(this));
        }
        prev.saturating_sub(1)
    }

    unsafe extern "system" fn vol_on_notify(
        this: *mut VolumeCallbackObj,
        p_notify: *const AudioVolumeNotificationData,
    ) -> i32 {
        if !p_notify.is_null() {
            let muted = (*p_notify).b_muted != 0;
            let volume = ((*p_notify).f_master_volume.clamp(0.0, 1.0) * 100.0).round() as u8;
            let _ = (*this).app.emit("windows-audio-changed", WindowsAudioPayload { volume, muted });
        }
        S_OK
    }

    static VOLUME_CALLBACK_VTBL: VolumeCallbackVtbl = VolumeCallbackVtbl {
        query_interface: vol_qi,
        add_ref: vol_add_ref,
        release: vol_release,
        on_notify: vol_on_notify,
    };

    #[repr(C)]
    struct DeviceNotifyVtbl {
        query_interface: unsafe extern "system" fn(*mut DeviceNotifyObj, *const GUID, *mut *mut c_void) -> i32,
        add_ref: unsafe extern "system" fn(*mut DeviceNotifyObj) -> u32,
        release: unsafe extern "system" fn(*mut DeviceNotifyObj) -> u32,
        on_device_state_changed: unsafe extern "system" fn(*mut DeviceNotifyObj, *const u16, u32) -> i32,
        on_device_added: unsafe extern "system" fn(*mut DeviceNotifyObj, *const u16) -> i32,
        on_device_removed: unsafe extern "system" fn(*mut DeviceNotifyObj, *const u16) -> i32,
        on_default_device_changed: unsafe extern "system" fn(*mut DeviceNotifyObj, i32, i32, *const u16) -> i32,
        on_property_value_changed: unsafe extern "system" fn(*mut DeviceNotifyObj, *const u16, *const c_void) -> i32,
    }

    #[repr(C)]
    struct DeviceNotifyObj {
        vtbl: *const DeviceNotifyVtbl,
        ref_count: AtomicU32,
        rebind_ev: isize,
    }

    unsafe extern "system" fn dev_qi(
        this: *mut DeviceNotifyObj,
        riid: *const GUID,
        ppv: *mut *mut c_void,
    ) -> i32 {
        if ppv.is_null() {
            return 0x8000_4003u32 as i32;
        }
        if !riid.is_null() && (guid_eq(&*riid, &IID_IUNKNOWN) || guid_eq(&*riid, &IID_IMM_NOTIFICATION_CLIENT)) {
            dev_add_ref(this);
            *ppv = this as *mut c_void;
            return S_OK;
        }
        *ppv = null_mut();
        E_NOINTERFACE
    }

    unsafe extern "system" fn dev_add_ref(this: *mut DeviceNotifyObj) -> u32 {
        (*this).ref_count.fetch_add(1, Ordering::SeqCst) + 1
    }

    unsafe extern "system" fn dev_release(this: *mut DeviceNotifyObj) -> u32 {
        let prev = (*this).ref_count.fetch_sub(1, Ordering::SeqCst);
        if prev == 1 {
            drop(Box::from_raw(this));
        }
        prev.saturating_sub(1)
    }

    unsafe extern "system" fn dev_state_changed(_: *mut DeviceNotifyObj, _: *const u16, _: u32) -> i32 { S_OK }
    unsafe extern "system" fn dev_added(_: *mut DeviceNotifyObj, _: *const u16) -> i32 { S_OK }
    unsafe extern "system" fn dev_removed(_: *mut DeviceNotifyObj, _: *const u16) -> i32 { S_OK }
    unsafe extern "system" fn dev_default_changed(
        this: *mut DeviceNotifyObj,
        flow: i32,
        role: i32,
        _dev_id: *const u16,
    ) -> i32 {
        if flow == 0 && role == 0 && (*this).rebind_ev != 0 {
            SetEvent((*this).rebind_ev as HANDLE);
        }
        S_OK
    }
    unsafe extern "system" fn dev_prop_changed(_: *mut DeviceNotifyObj, _: *const u16, _: *const c_void) -> i32 { S_OK }

    static DEVICE_NOTIFY_VTBL: DeviceNotifyVtbl = DeviceNotifyVtbl {
        query_interface: dev_qi,
        add_ref: dev_add_ref,
        release: dev_release,
        on_device_state_changed: dev_state_changed,
        on_device_added: dev_added,
        on_device_removed: dev_removed,
        on_default_device_changed: dev_default_changed,
        on_property_value_changed: dev_prop_changed,
    };

    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
    type GetDefaultEpFn = unsafe extern "system" fn(*mut c_void, i32, i32, *mut *mut c_void) -> i32;
    type RegNotifyFn = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
    type ActivateFn = unsafe extern "system" fn(*mut c_void, *const GUID, u32, *const c_void, *mut *mut c_void) -> i32;
    type GetVolScalarFn = unsafe extern "system" fn(*mut c_void, *mut f32) -> i32;
    type GetMuteFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;

    thread::spawn(move || unsafe {
        unsafe fn com_release(ptr: *mut c_void) {
            if !ptr.is_null() {
                let vtbl = *(ptr as *const *const usize);
                let release: ReleaseFn = std::mem::transmute(*vtbl.add(2));
                release(ptr);
            }
        }

        let hr_init = CoInitializeEx(null(), COINIT_MULTITHREADED as u32);
        let should_uninit = hr_init == 0 || hr_init == 1;

        let mut enum_ptr: *mut c_void = null_mut();
        let hr = CoCreateInstance(
            &CLSID_MM_DEVICE_ENUMERATOR,
            null_mut(),
            CLSCTX_ALL,
            &IID_IMM_DEVICE_ENUMERATOR,
            &mut enum_ptr,
        );
        if hr < 0 || enum_ptr.is_null() {
            if should_uninit { CoUninitialize(); }
            return;
        }

        let rebind_ev = CreateEventW(null(), 0, 0, null());
        let dev_cb = Box::into_raw(Box::new(DeviceNotifyObj {
            vtbl: &DEVICE_NOTIFY_VTBL,
            ref_count: AtomicU32::new(1),
            rebind_ev: rebind_ev as isize,
        }));
        let enum_vtbl = *(enum_ptr as *const *const usize);
        let reg_dev_notify: RegNotifyFn = std::mem::transmute(*enum_vtbl.add(6));
        let _ = reg_dev_notify(enum_ptr, dev_cb as *mut c_void);

        loop {
            let mut dev_ptr: *mut c_void = null_mut();
            let get_def_ep: GetDefaultEpFn = std::mem::transmute(*enum_vtbl.add(4));
            let hr_dev = get_def_ep(enum_ptr, 0, 0, &mut dev_ptr);

            let mut ep_ptr: *mut c_void = null_mut();
            if hr_dev >= 0 && !dev_ptr.is_null() {
                let dev_vtbl = *(dev_ptr as *const *const usize);
                let activate: ActivateFn = std::mem::transmute(*dev_vtbl.add(3));
                let _ = activate(dev_ptr, &IID_IAUDIO_ENDPOINT_VOLUME, CLSCTX_ALL, null(), &mut ep_ptr);
            }

            if !ep_ptr.is_null() {
                let ep_vtbl = *(ep_ptr as *const *const usize);
                let get_vol: GetVolScalarFn = std::mem::transmute(*ep_vtbl.add(9));
                let get_mute: GetMuteFn = std::mem::transmute(*ep_vtbl.add(15));
                let mut vol: f32 = 0.0;
                let mut muted: i32 = 0;
                if get_vol(ep_ptr, &mut vol) >= 0 && get_mute(ep_ptr, &mut muted) >= 0 {
                    let _ = app.emit(
                        "windows-audio-changed",
                        WindowsAudioPayload {
                            volume: (vol.clamp(0.0, 1.0) * 100.0).round() as u8,
                            muted: muted != 0,
                        },
                    );
                }

                let vol_cb = Box::into_raw(Box::new(VolumeCallbackObj {
                    vtbl: &VOLUME_CALLBACK_VTBL,
                    ref_count: AtomicU32::new(1),
                    app: app.clone(),
                }));
                let reg_vol_cb: RegNotifyFn = std::mem::transmute(*ep_vtbl.add(3));
                let unreg_vol_cb: RegNotifyFn = std::mem::transmute(*ep_vtbl.add(4));
                let registered = reg_vol_cb(ep_ptr, vol_cb as *mut c_void) >= 0;

                if !rebind_ev.is_null() {
                    WaitForSingleObject(rebind_ev, 0xFFFF_FFFF);
                    thread::sleep(std::time::Duration::from_millis(200));
                    let _ = WaitForSingleObject(rebind_ev, 0);
                } else {
                    thread::sleep(std::time::Duration::from_secs(5));
                }

                if registered {
                    let _ = unreg_vol_cb(ep_ptr, vol_cb as *mut c_void);
                }
                com_release(vol_cb as *mut c_void);
                com_release(ep_ptr);
            } else if !rebind_ev.is_null() {
                WaitForSingleObject(rebind_ev, 5000);
                let _ = WaitForSingleObject(rebind_ev, 0);
            } else {
                thread::sleep(std::time::Duration::from_secs(5));
            }

            if !dev_ptr.is_null() {
                com_release(dev_ptr);
            }
        }
    });
}
