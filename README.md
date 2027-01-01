# Ajazz AK820 Monochrome by hellomasn

A lightweight, 100% offline Windows desktop configurator built with **Tauri v2 + Rust** and vanilla HTML/CSS/JS for the **Ajazz AK820 Monochrome (Wired USB-C V1)** mechanical keyboard.

No cloud accounts, no telemetry, no background tray process, and no heavy Electron bloat. All remaps, macros, and lighting settings are written directly to the keyboard's onboard memory.

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/lighting-white-iceblue.png" alt="Lighting Simulation — White Edition (Ice-Blue LED)" width="100%" />
  <br />
  <sub><b>Lighting Simulation</b> — White Edition (Ice-Blue LED, Dark Theme)</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/remap-dark-black.png" alt="Key Remap — Dark Theme & Black Edition" width="100%" />
      <br />
      <sub><b>Key Remap</b> — Dark Theme &amp; Black Edition</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/remap-light-white.png" alt="Key Remap — Light Theme & White Edition" width="100%" />
      <br />
      <sub><b>Key Remap</b> — Light Theme &amp; White Edition</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/lighting-black-whiteled.png" alt="Lighting Simulation — Black Edition (White LED)" width="100%" />
      <br />
      <sub><b>Lighting Simulation</b> — Black Edition (White LED)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/macros-dark.png" alt="Macro Editor" width="100%" />
      <br />
      <sub><b>Macro Editor</b> — Action Sequence &amp; Timing</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/settings-dark.png" alt="Settings & Hardware Info" width="100%" />
      <br />
      <sub><b>Settings</b> — Device Info, FN Shortcuts &amp; Backup</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/welcome.png" alt="First-Launch Welcome Onboarding" width="100%" />
      <br />
      <sub><b>Welcome</b> — First-Launch Setup (EN/ID &amp; Theme)</sub>
    </td>
  </tr>
</table>

---

## Key Features

- **Accurate 82-Key Physical Layout + Rotary Knob**
  - Includes the physical **`Del`** key (`HID 76`) missing in some OEM tools, plus real-time volume/mute feedback synced via Windows **CoreAudio** event callbacks (0% polling).
- **Dual Keyboard Visual Editions**
  - Switch between **White (Ice-Blue LED)** and **Black (White LED)** visual decks independently of the app theme.
  - Double-click the **White** edition toggle to cycle subtle body tone presets (`Balanced`, `Dim`, `Soft`, `Bright`).
- **Key Remapping (`680K-V6` Onboard Memory)**
  - **105 Standard Keys**, **20 Multimedia Actions**, **20 Quick Shortcuts** (`4×5`), **`F13–F24` Extra Hotkeys**, and a **Custom Shortcut Builder** (`Ctrl / Shift / Alt / Win` + primary key).
  - Live key press feedback and **Key Test** mode right inside the app.
- **19 Calibrated Backlight Simulations**
  - Hardware-matched visual previews for all 19 built-in effects (Static, Breathing, Windmill, Wave, Streaming Light, Diagonal Flow, Water Ripple, Dot Sparkle, Key Glow, Snow Trail, Key Ripple, Blossom, Marquee, Rotation Storm, Snake Marquee, Starry, Stream Flow, Diagonal Shift, Sine Wave).
  - Honest brightness steps matching physical AK820 hardware behavior (**`Off | 25% | 50% | 75% | 100%`**) and 5 speed levels.
  - Pure GPU compositor rendering; animations pause automatically outside the **Lighting** tab or when minimized.
- **Macro Editor**
  - Record live keystrokes or build sequences manually (**up to 30 actions per macro**, delays up to **31,000 ms**).
  - Actual / Fixed / `10 ms` timing modes, repeat count, **Duplicate**, **Type Text** generator, JSON import/export, and a local visual **Test Preview** that highlights steps without sending synthetic inputs to Windows.
- **Keyboard Profiles & Backups**
  - Create **1–8 independent profiles** (separate remaps & lighting per profile, shared Macro Library).
  - One-click **Export / Import Backup (`.json`)** to save or restore all profiles, macros, lighting, theme, and language settings.
- **First-Launch Welcome Onboarding & Monochrome UI**
  - One-time welcome modal with instant top-right **Language (`EN`/`ID`)** and **Theme + Keyboard (`Dark/Black` ↔ `Light/White`)** toggles plus creator support links (**Instagram / TikTok / Email**).
  - **27-step per-menu interactive guides** (`Remap 10`, `Lighting 5`, `Macro 7`, `Settings 5`) inside a morphing `?` ↔ Notification hub.
  - Pure neutral monochrome **Dark** and **Light** themes with uniform **Plus Jakarta Sans** typography (bundled locally offline).
  - Full bilingual interface: **English (`EN`, default)** and **Bahasa Indonesia (`ID`)**.

---

## Compatibility & System Requirements

| Item | Requirement |
| :--- | :--- |
| **Keyboard** | Ajazz AK820 Monochrome — **Wired USB-C V1** (`VID 0x1A2C`, `PID 0x6E81`, Control `UsagePage 0xFF01`, `680K-V6`, Firmware `v8`) |
| **OS** | Windows 10 (64-bit) or Windows 11 (64-bit) |
| **Runtime** | Microsoft Edge WebView2 Runtime (pre-installed on Windows 11 and most updated Windows 10 systems) |
| **Network** | None — **100% offline** |

> **Note:** Wireless/Tri-mode or RGB variants of the AK820 use different USB PIDs/protocols and are intentionally filtered out for hardware safety.

---

## Performance & Resource Footprint

| Metric | Measurement |
| :--- | :--- |
| **Standalone Installer** | ~2.9 MB (`.exe`) |
| **Installed Disk Size** | ~5.6 MB (`Ajazz AK820 Monochrome.exe` + `WebView2Loader.dll` + uninstaller) |
| **Local WebView2 Cache** | ~50 MB (browser profile storage under `%LOCALAPPDATA%`) |
| **RAM While Open** | ~95–150 MB total (Rust host + WebView2 renderer — roughly 3× lighter than typical Electron drivers) |
| **RAM / CPU When Closed** | **0 MB / 0%** (no system tray resident, no Windows startup entry) |
| **Idle CPU While Open** | ~0% (event-driven `WM_DEVICECHANGE` USB hotplug & CoreAudio callbacks) |

---

## Installation

1. Download the latest `Ajazz_AK820_Monochrome_Setup_vX.Y.Z.exe` from the **Releases** page.
2. Run the installer and follow the setup steps.
   - Because this is an unsigned open-source build, Windows SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway** if you trust this release, or build directly from source below.
3. Optional silent install flags:
   ```powershell
   .\Ajazz_AK820_Monochrome_Setup_v2.1.55.exe --silent --no-launch
   ```
4. To uninstall cleanly (leaves keyboard onboard memory intact), use **Windows Settings → Apps → Installed apps → Ajazz AK820 Monochrome by hellomasn**.

---

## Hardware Safety & Stability

- **Exact `680K-V6` Protocol Parity:** Verified byte-for-byte against golden `680K-V6` protocol byte vectors (`tests/test_protocol.js`), writing exclusively to `UsagePage 0xFF01`, `Report ID 7`, 63-byte payload.
- **Overlapped Win32 HID & Recovery:** Uses per-device locking, `FILE_FLAG_OVERLAPPED`, a `2000 ms` write timeout, `CancelIoEx` on timeout, and automatic `endMacro` (`0x07 0xAB 0xCD 0xEF 0x00`) recovery so a mid-transfer timeout never leaves the keyboard stuck.
- **Smart Profile Diff & EEPROM Cooldown:** Switching profiles with identical key bindings sends only 1 lighting packet instead of rewriting key memory.
- **Windows 11 `SC_KEYMENU` Deadlock Guard:** Prevents the classic frameless WebView2 system-menu capture freeze when pressing `Alt`/`F10`.
- **Anti-Hook Mitigation & Startup Watchdog:** Enables `ProcessExtensionPointDisablePolicy` and a startup `app_ui_ready` watchdog (with 1× auto-recovery and clear diagnostics) to defend against third-party overlay DLL injection crashes such as RivaTuner Statistics Server (`RTSSHooks64.dll`).

---

## Building from Source & Running Tests

### Prerequisites
- **Node.js** (for running automated verification scripts)
- **Rust** toolchain (`stable`) with Windows target (`x86_64-pc-windows-msvc` or `x86_64-pc-windows-gnu`)
- **.NET Framework 4.x `csc.exe`** (included with Windows, only needed to package the standalone installer)

### 1. Run Verification Tests
```powershell
node --check frontend\js\app.js
node --check frontend\js\ak820-data.js
node tests\validate_v21.js
node tests\test_protocol.js
node tests\test_recovery.js
```

### 2. Build Release Binary
```powershell
$proj = (Get-Location).Path
$env:RUSTFLAGS = "--remap-path-prefix=$proj=/src --remap-path-prefix=$env:USERPROFILE=/user"
Set-Location src-tauri
cargo build --release
Copy-Item target\release\ajazz-ak820-studio.exe "..\Ajazz AK820 Monochrome.exe" -Force
Copy-Item target\release\WebView2Loader.dll "..\WebView2Loader.dll" -Force
Set-Location ..
```

### 3. Hardware Self-Test (Headless)
With the keyboard plugged in via USB-C:
```powershell
Start-Process -FilePath ".\Ajazz AK820 Monochrome.exe" -ArgumentList '--selftest' -Wait
Get-Content .\selftest_output.json
Remove-Item .\selftest_output.json
```
Confirm `featureHandleOk: true`, `overlappedWriteHandleOk: true`, and your `firmwareVersion` (e.g. `"8"`).

### 4. Package Standalone Installer (Optional)
```powershell
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$ver = '2.1.55'
$proj = (Get-Location).Path
$ico = "$proj\src-tauri\icons\icon.ico"
$logo = "$proj\src-tauri\icons\128x128.png"
$stageDir = "$env:TEMP\ajazz_payload_stage"
$payloadZip = "$env:TEMP\ajazz_payload.zip"
$setupOut = "$proj\Ajazz_AK820_Monochrome_Setup_v$ver.exe"

Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

Copy-Item "$proj\Ajazz AK820 Monochrome.exe", "$proj\WebView2Loader.dll" $stageDir -Force
& $csc /nologo /target:winexe /optimize+ "/win32icon:$ico" "/out:$stageDir\Uninstall Ajazz AK820 Monochrome.exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll "$proj\installer\AjazzUninstaller.cs"
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
& $csc /nologo /target:winexe /optimize+ "/win32icon:$ico" "/out:$setupOut" "/resource:$payloadZip,AjazzSetup.payload.zip" "/resource:$logo,AjazzSetup.logo.png" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll "$proj\installer\AjazzSetup.cs"
```

---

## Troubleshooting

- **Keyboard not detected or unresponsive:** Click the **Refresh** icon next to `Connected (USB-C)` in the sidebar footer to safely reopen the HID handle and send recovery packets without unplugging the cable.
- **Blank window or crash with RivaTuner / MSI Afterburner:** Add `Ajazz AK820 Monochrome.exe` to RivaTuner Statistics Server (RTSS) with **Application detection level = None**.
- **WebView2 missing on older Windows 10:** Install the free Evergreen *Microsoft Edge WebView2 Runtime* from Microsoft.
- **Hardware factory reset (if needed):** Hold **`FN + Space`** for 3 seconds directly on the keyboard.

---

## Project Structure

```text
├── docs/screenshots/       # High-resolution UI preview screenshots
├── frontend/               # Vanilla HTML, CSS, local Plus Jakarta Sans fonts, 2K optical masks & JS controllers
├── src-tauri/              # Tauri v2 + Rust host (Win32 Overlapped HID, CoreAudio callback, safety guards)
├── installer/              # Standalone C# setup & uninstaller sources
├── tests/                  # DOM/i18n/privacy validator, 680K-V6 byte-vector & recovery tests
├── LICENSE                 # MIT License
└── README.md
```

---

## Credits & Contact

Designed & engineered by **hellomasn** for the Ajazz AK820 Monochrome community.

- **Instagram:** [@hellomasn.ig](https://instagram.com/hellomasn.ig)
- **TikTok:** [@hellomasn](https://tiktok.com/@hellomasn)
- **Email:** [hellomasn.id@gmail.com](mailto:hellomasn.id@gmail.com)

---

## License

Released under the [MIT License](LICENSE).

*Disclaimer: This is an independent community project and is not affiliated with or endorsed by Ajazz.*
