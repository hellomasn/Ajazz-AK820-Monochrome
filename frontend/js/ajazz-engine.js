/* ==========================================================================
   Ajazz AK820 Monochrome Studio v2.0 — Verbatim Official 680K-V6 USB Engine
   Direct Win32 HID transport via Tauri + Rust (VID 0x1A2C / PID 0x6E81)
   Zero protocol guessing: byte layouts match official Ajazz class I 1:1.
   ========================================================================== */
(function (root) {
  'use strict';

  const TARGET_VID = 0x1A2C;
  const TARGET_PID = 0x6E81;
  const TARGET_USAGE_PAGE = 0xFF01;
  const DEFAULT_REPORT_ID = 7;
  const DEFAULT_REPORT_COUNT = 63;

  function isDisconnectError(err, transport) {
    if (transport && !transport.connected) return true;
    const msg = String((err && err.message) || err || '');
    return /Device not connected|HID device closed|HID device not found|err=1167\b|err=5\b|CreateFileW failed/i.test(msg);
  }

  /**
   * Low-level Tauri Win32 HID Transport (mirrors official Ajazz hid_write & hid_get_feature_report)
   */
  class TauriHidTransport {
    constructor(opts) {
      opts = opts || {};
      this._invoke = opts.invoke || null;
      this._listen = opts.listen || null;
      this.deviceInfo = null;
      this.deviceId = null;
      this.vendorId = 0;
      this.productId = 0;
      this.productName = 'Ajazz AK820';
      this.reportId = DEFAULT_REPORT_ID;
      this.reportCount = DEFAULT_REPORT_COUNT;
      this.connected = false;
      this._queue = Promise.resolve();
      this._unlisteners = [];
    }

    _getInvoke() {
      if (this._invoke) return this._invoke;
      if (typeof window !== 'undefined' && window.__TAURI__ && window.__TAURI__.core) {
        return window.__TAURI__.core.invoke;
      }
      return null;
    }

    _getListen() {
      if (this._listen) return this._listen;
      if (typeof window !== 'undefined' && window.__TAURI__ && window.__TAURI__.event) {
        return window.__TAURI__.event.listen;
      }
      return null;
    }

    _pickControlDevice(devices) {
      if (!Array.isArray(devices) || devices.length === 0) return null;
      // Strict hardware safety match: ONLY VID 0x1A2C, PID 0x6E81, UsagePage 0xFF01 with outputReports
      return devices.find((d) => {
        if (d.vendorId !== TARGET_VID || d.productId !== TARGET_PID) return false;
        const cols = d.collections || [];
        return cols.some((c) => c.usagePage === TARGET_USAGE_PAGE && c.outputReports && c.outputReports.length > 0);
      }) || null;
    }

    _extractReportCaps(dev) {
      let reportId = DEFAULT_REPORT_ID;
      let reportCount = DEFAULT_REPORT_COUNT;
      const cols = dev.collections || [];
      for (const c of cols) {
        if (c.outputReports && c.outputReports.length > 0) {
          const rep = c.outputReports[0];
          if (typeof rep.reportId === 'number' && rep.reportId > 0) {
            reportId = rep.reportId;
          }
          if (rep.items && rep.items.length > 0) {
            let totalBytes = 0;
            for (const it of rep.items) {
              const bits = (it.reportSize || 8) * (it.reportCount || 0);
              totalBytes += Math.ceil(bits / 8);
            }
            if (totalBytes > 0) reportCount = totalBytes;
          }
          break;
        }
      }
      return { reportId, reportCount };
    }

    async connect() {
      const invoke = this._getInvoke();
      if (!invoke) {
        this.connected = false;
        return false;
      }
      const list = await invoke('hid_list_devices');
      const dev = this._pickControlDevice(list);
      if (!dev) {
        this.connected = false;
        this.deviceId = null;
        this.deviceInfo = null;
        return false;
      }
      const caps = this._extractReportCaps(dev);
      await invoke('hid_open_device', { id: dev.id });
      this.deviceInfo = dev;
      this.deviceId = dev.id;
      this.vendorId = dev.vendorId;
      this.productId = dev.productId;
      this.productName = dev.productName || 'Ajazz AK820';
      this.reportId = caps.reportId;
      this.reportCount = caps.reportCount;
      this.connected = true;
      return true;
    }

    async disconnect() {
      const invoke = this._getInvoke();
      const id = this.deviceId;
      this.connected = false;
      this.deviceId = null;
      this.deviceInfo = null;
      if (invoke && id) {
        try {
          await invoke('hid_close_device', { id });
        } catch (_) {}
      }
    }

    /**
     * Exact verbatim Ajazz hid_write(arr65):
     * Slices arr[1..], truncates to reportCount (63), sends with reportId (7).
     * Wire packet sent by Win32 WriteFile is [reportId, ...63_bytes] = 64 bytes.
     */
    async hid_write(arr65) {
      if (!this.connected || !this.deviceId) {
        throw new Error('Device not connected');
      }
      const invoke = this._getInvoke();
      if (!invoke) throw new Error('Tauri invoke unavailable');

      // Mirror official webhid_send_command padding + hid_write slicing
      const padded = new Array(Math.max(33, arr65.length)).fill(0);
      for (let i = 0; i < arr65.length; i++) {
        padded[i] = arr65[i] & 0xFF;
      }
      const sliced = padded.slice(1);
      const payload = sliced.length > this.reportCount
        ? sliced.slice(0, this.reportCount)
        : sliced;

      await invoke('hid_send_report', {
        id: this.deviceId,
        reportId: this.reportId,
        data: payload
      });
    }

    /**
     * Exact verbatim Ajazz hid_get_feature_report(reportId, cmdArr):
     * Calls Win32 HidD_GetFeature and wraps result in DataView.
     */
    async hid_get_feature_report(reportId) {
      if (!this.connected || !this.deviceId) {
        throw new Error('Device not connected');
      }
      const invoke = this._getInvoke();
      if (!invoke) throw new Error('Tauri invoke unavailable');

      const bytes = await invoke('hid_receive_feature_report', {
        id: this.deviceId,
        reportId: Number(reportId) || this.reportId
      });
      const u8 = new Uint8Array(bytes || []);
      return new DataView(u8.buffer);
    }

    enqueue(taskFn) {
      const next = this._queue.then(() => taskFn(), () => taskFn());
      this._queue = next.catch(() => {});
      return next;
    }

    async watchHotplug(onConnect, onDisconnect) {
      const listen = this._getListen();
      if (!listen) return;
      const u1 = await listen('hid-device-connect', (ev) => {
        if (onConnect) onConnect(ev.payload);
      });
      const u2 = await listen('hid-device-disconnect', (ev) => {
        if (onDisconnect) onDisconnect(ev.payload);
      });
      this._unlisteners.push(u1, u2);
    }

    dispose() {
      for (const u of this._unlisteners) {
        try { if (typeof u === 'function') u(); } catch (_) {}
      }
      this._unlisteners = [];
    }
  }

  /**
   * Verbatim Official Ajazz 680K-V6 Protocol Class
   * Every packet header, delay encoding, and 21-packet macro/key sequence
   * is preserved 1:1 from official Ajazz class I.
   */
  class Protocol680KV6 {
    constructor(transport, opts) {
      opts = opts || {};
      this.transport = transport;
      // Allow zero-ms delay override strictly for fast unit tests; runtime always uses real delays
      this._delayScale = typeof opts.delayScale === 'number' ? opts.delayScale : 1;
      this._lastLightWriteAt = 0;
    }

    delay(ms) {
      const scaled = Math.round(ms * this._delayScale);
      if (scaled <= 0) return Promise.resolve();
      return new Promise((resolve) => setTimeout(resolve, scaled));
    }

    async setData(arr65) {
      return this.transport.hid_write(arr65);
    }

    async waitForChannelClear() {
      const start = Date.now();
      while (Date.now() - start < 8000) {
        if (!this.transport.connected) return false;
        await this.delay(1000);
        if (!this.transport.connected) return false;
        const probe = new Array(65).fill(0);
        probe[0] = 7;
        probe[1] = 171;
        probe[2] = 205;
        probe[3] = 239;
        const t0 = Date.now();
        let failed = false;
        try {
          await this.setData(probe);
        } catch (err) {
          if (isDisconnectError(err, this.transport)) return false;
          failed = true;
        }
        if (!failed && Date.now() - t0 < 500) {
          return true;
        }
      }
      return false;
    }

    async getFirmwareVersion() {
      try {
        const dv = await this.transport.hid_get_feature_report(7);
        if (dv && dv.byteLength >= 2) {
          const offset = dv.getUint8(0) === 7 ? 1 : 0;
          if (dv.byteLength >= offset + 2) {
            const hi = dv.getUint8(offset);
            const lo = dv.getUint8(offset + 1);
            const ver = (hi << 8) | lo;
            if (ver > 0) return ver.toString();
          }
        }
        return '';
      } catch (_) {
        return '';
      }
    }

    convertKeyCode(code) {
      return code;
    }

    /**
     * Exact verbatim Ajazz getDelayTime680KV6(actionBit, delayMs)
     * actionBit: 0 = key down, 1 = key up
     */
    getDelayTime680KV6(actionBit, delayMs) {
      let result = 0;
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, s = 0, c = 0, d = 0;
      const safeDelay = (typeof delayMs === 'number' && Number.isFinite(delayMs)) ? Math.max(0, delayMs) : 10;
      let t = safeDelay < 31000 ? safeDelay : 31000;
      if (t >= 0 && t <= 10) {
        b0 = 1;
      } else if (t > 10 && t <= 310) {
        d = Math.floor(t / 10);
      } else if (t > 310 && t <= 1550) {
        d = Math.floor(t / 50);
        s = 1;
      } else if (t > 1550 && t <= 3100) {
        d = Math.floor(t / 100);
        s = 1;
      } else if (t > 3100 && t <= 31000) {
        d = Math.floor(t / 1000);
        s = 1;
        c = 1;
      }
      if (d !== 0) {
        b0 = d % 2;
        d = Math.floor(d / 2);
        b1 = d % 2;
        d = Math.floor(d / 2);
        b2 = d % 2;
        d = Math.floor(d / 2);
        b3 = d % 2;
        d = Math.floor(d / 2);
        b4 = d % 2;
      }
      result = 128 * actionBit + 64 * c + 32 * s + 16 * b4 + 8 * b3 + 4 * b2 + 2 * b1 + b0;
      return result > 1 ? result : 1;
    }

    generateMacroEventsForBuffer(buf, offset, actions) {
      let o = offset;
      for (const act of actions) {
        if (act.type === 2) {
          const code = this.convertKeyCode(act.code);
          if (act.action === 1) {
            buf[o++] = code;
            buf[o++] = this.getDelayTime680KV6(0, act.delay || 10);
          } else if (act.action === 2) {
            buf[o++] = code;
            buf[o++] = this.getDelayTime680KV6(1, act.delay || 10);
          }
        }
      }
    }

    generateShortcutEventsForBuffer(buf, offset, keyInfo) {
      let o = offset;
      const mods = keyInfo.code1;
      const key = keyInfo.code2;
      if (1 & mods) { buf[o++] = 224; buf[o++] = this.getDelayTime680KV6(0, 10); }
      if (2 & mods) { buf[o++] = 225; buf[o++] = this.getDelayTime680KV6(0, 10); }
      if (4 & mods) { buf[o++] = 226; buf[o++] = this.getDelayTime680KV6(0, 10); }
      if (8 & mods) { buf[o++] = 227; buf[o++] = this.getDelayTime680KV6(0, 10); }
      buf[o++] = key; buf[o++] = this.getDelayTime680KV6(0, 10);
      buf[o++] = key; buf[o++] = this.getDelayTime680KV6(1, 10);
      if (8 & mods) { buf[o++] = 227; buf[o++] = this.getDelayTime680KV6(1, 10); }
      if (4 & mods) { buf[o++] = 226; buf[o++] = this.getDelayTime680KV6(1, 10); }
      if (2 & mods) { buf[o++] = 225; buf[o++] = this.getDelayTime680KV6(1, 10); }
      if (1 & mods) { buf[o++] = 224; buf[o++] = this.getDelayTime680KV6(1, 10); }
    }

    /**
     * Exact verbatim Ajazz setLightMode({ mode, brightness, speed })
     * mode: 1 or 3..20; brightness: 1..5; speed: 1..5
     */
    async setLightMode(cfg) {
      const mode = Math.max(1, Math.min(20, Number(cfg.mode) || 1));
      const brightness = Math.max(1, Math.min(5, Number(cfg.brightness) || 5));
      const speed = Math.max(1, Math.min(5, Number(cfg.speed) || 3));
      const t = new Array(65).fill(0);
      t[1] = 255;
      t[2] = 255;
      t[3] = mode - 1;
      t[4] = brightness - 1;
      t[5] = speed - 1;
      t[6] = 0;
      t[7] = 0;
      await this.setData(t);
      await this.delay(10);
      this._lastLightWriteAt = Date.now();
    }

    /**
     * Exact verbatim Ajazz setAllKeyDataFromKeyInfos680KV6(profile, layer, layoutKeys, layerKeyInfos, macroProfiles)
     */
    async setAllKeyDataFromKeyInfos680KV6(profile, layer, layoutKeys, layerKeyInfos, macroProfiles) {
      const macros = [];
      const shortcuts = [];
      const singleKeys = [];

      for (let idx = 0; idx < layerKeyInfos.length && idx < layoutKeys.length; idx++) {
        const info = layerKeyInfos[idx];
        const origCode = layoutKeys[idx] ? layoutKeys[idx].code : 0;
        if (!info || !origCode) continue;

        if (info.type === 0) {
          if (info.code2 !== origCode) {
            singleKeys.push({ keyCode: origCode, newKeyCode: info.code2 });
          }
        } else if (info.type === 1) {
          shortcuts.push({ keyCode: origCode, keyInfo: info });
        } else if (info.type === 2) {
          const mIdx = info.code2;
          const mProf = macroProfiles ? macroProfiles[mIdx] : null;
          const list = (mProf && Array.isArray(mProf.list)) ? mProf.list : [];
          if (list.length > 0) {
            const repeatCount = Math.min(Math.max((mProf && mProf.count) || 1, 1), 255);
            macros.push({ keyCode: origCode, macroActions: list, repeatCount });
          }
        }
      }

      await this.setAllKeyData680KV6(profile, layer, macros, shortcuts, singleKeys);
      return { macros: macros.length, shortcuts: shortcuts.length, singleKeys: singleKeys.length };
    }

    /**
     * Exact verbatim Ajazz 21-packet 680K-V6 key + macro + shortcut synchronization
     */
    async setAllKeyData680KV6(_profile, _layer, macros, shortcuts, singleKeys) {
      // Mandatory official Ajazz EEPROM lighting commit cooldown enforced globally across all paths
      if (this._lastLightWriteAt > 0) {
        const elapsedSinceLight = Date.now() - this._lastLightWriteAt;
        this._lastLightWriteAt = 0;
        if (elapsedSinceLight >= 0 && elapsedSinceLight < 600) {
          await this.delay(600 - elapsedSinceLight);
        }
      }

      // Phase 1: Macro & Shortcut Init Packet (0x07 0x01 0x23 0x45 0x67)
      const initMacro = new Array(65).fill(0);
      initMacro[0] = 7;
      initMacro[1] = 1;
      initMacro[2] = 35;
      initMacro[3] = 69;
      initMacro[4] = 103;

      const rawBuf = new Array(1200).fill(0);
      let s = 0;
      let count = 0;

      for (const m of macros) {
        if (count >= 12) break;
        const acts = (m.macroActions || []).slice(0, 30);
        rawBuf[s] = 0;
        rawBuf[s + 1] = 0;
        rawBuf[s + 2] = m.keyCode;
        let rep = m.repeatCount || 1;
        if (rep < 1) rep = 1;
        if (rep > 255) rep = 255;
        rawBuf[s + 3] = rep;
        this.generateMacroEventsForBuffer(rawBuf, s + 4, acts);
        s += 64;
        count++;
      }

      for (const sc of shortcuts) {
        if (count >= 12) break;
        rawBuf[s] = 0;
        rawBuf[s + 1] = 0;
        rawBuf[s + 2] = sc.keyCode;
        rawBuf[s + 3] = 1;
        this.generateShortcutEventsForBuffer(rawBuf, s + 4, sc.keyInfo);
        s += 64;
        count++;
      }

      // Pack 128 x 6-byte slices into 1024 bytes with [0x07, 0x88] 2-byte prefix per 8-byte block
      let d = 0;
      const packed = new Array(1200).fill(0);
      let h = 0;
      for (let i = 0; i < 128; i++) {
        packed[h] = 7;
        packed[h + 1] = 136;
        for (let j = 0; j < 6; j++) {
          packed[h + 2 + j] = rawBuf[d + j];
        }
        h += 8;
        d += 6;
      }

      // End Macro Packet (0x07 0xAB 0xCD 0xEF 0x00)
      const endMacro = new Array(65).fill(0);
      endMacro[0] = 7;
      endMacro[1] = 171;
      endMacro[2] = 205;
      endMacro[3] = 239;
      endMacro[4] = 0;

      for (let attempt = 0; attempt <= 2; attempt++) {
        if (attempt > 0) {
          const cleared = await this.waitForChannelClear();
          if (!cleared && !this.transport.connected) {
            throw new Error('Device not connected');
          }
        }
        let enteredMacroMode = false;
        let congested = false;
        let fatalDisconnectErr = null;
        try {
          await this.setData(initMacro);
          enteredMacroMode = true;
          await this.delay(60);

          h = 0;
          for (let pktIdx = 0; pktIdx < 16; pktIdx++) {
            const pkt = new Array(65).fill(0);
            for (let b = 0; b < 64; b++) {
              pkt[b] = packed[h + b];
            }
            const t0 = Date.now();
            try {
              await this.setData(pkt);
            } catch (err) {
              if (isDisconnectError(err, this.transport)) {
                fatalDisconnectErr = err;
              } else {
                congested = true;
              }
              break;
            }
            const elapsed = Date.now() - t0;
            if (elapsed > 1800) {
              congested = true;
              break;
            }
            h += 64;
            await this.delay(35);
          }
        } catch (err) {
          if (isDisconnectError(err, this.transport)) {
            fatalDisconnectErr = err;
          } else {
            congested = true;
          }
        } finally {
          // ALWAYS send endMacro if we entered Macro Programming Mode so keyboard NEVER stays stuck!
          if (enteredMacroMode && this.transport.connected && !fatalDisconnectErr) {
            await this.delay(35);
            try { await this.setData(endMacro); } catch (_) {}
          } else if (enteredMacroMode && fatalDisconnectErr && this.transport.connected) {
            try { await this.setData(endMacro); } catch (_) {}
          }
        }

        if (fatalDisconnectErr) throw fatalDisconnectErr;
        if (congested && attempt < 2) continue;
        if (congested) throw new Error('USB_MACRO_SYNC_CONGESTED');
        break;
      }

      // Phase 2: Single-Key Remap Block (3 packets)
      await this.delay(150);

      // Init Single-Key (0x07 0x76 0x54 0x32 0x10)
      const initSingle = new Array(65).fill(0);
      initSingle[0] = 7;
      initSingle[1] = 118;
      initSingle[2] = 84;
      initSingle[3] = 50;
      initSingle[4] = 16;

      // Pack up to 12 single-key pairs (orig at [0..11], new at [12..23])
      const singleBuf = new Array(65).fill(0);
      for (let i = 0; i < Math.min(singleKeys.length, 12); i++) {
        singleBuf[i] = singleKeys[i].keyCode;
        singleBuf[i + 12] = singleKeys[i].newKeyCode;
      }

      // Wrap in 8 x [0x07, 0x99, 6 bytes] = 64 bytes
      const singlePkt = new Array(65).fill(0);
      let m = 0;
      h = 0;
      for (let i = 0; i < 8; i++) {
        singlePkt[h] = 7;
        singlePkt[h + 1] = 153;
        for (let j = 0; j < 6; j++) {
          singlePkt[h + 2 + j] = singleBuf[m + j];
        }
        h += 8;
        m += 6;
      }

      // End Single-Key (0x07 0xFE 0xDC 0xBA 0x00)
      const endSingle = new Array(65).fill(0);
      endSingle[0] = 7;
      endSingle[1] = 254;
      endSingle[2] = 220;
      endSingle[3] = 186;
      endSingle[4] = 0;

      for (let attempt = 0; attempt <= 2; attempt++) {
        if (attempt > 0) {
          const cleared = await this.waitForChannelClear();
          if (!cleared && !this.transport.connected) {
            throw new Error('Device not connected');
          }
        }
        let enteredSingleMode = false;
        let congested = false;
        let fatalDisconnectErr = null;
        try {
          await this.setData(initSingle);
          enteredSingleMode = true;
          await this.delay(35);
          const t0 = Date.now();
          await this.setData(singlePkt);
          if (Date.now() - t0 > 1800) {
            congested = true;
          }
        } catch (err) {
          if (isDisconnectError(err, this.transport)) {
            fatalDisconnectErr = err;
          } else {
            congested = true;
          }
        } finally {
          // ALWAYS exit Single-Key Programming Mode so keyboard NEVER stays frozen!
          if (enteredSingleMode && this.transport.connected && !fatalDisconnectErr) {
            await this.delay(35);
            try { await this.setData(endSingle); } catch (_) {}
          } else if (enteredSingleMode && fatalDisconnectErr && this.transport.connected) {
            try { await this.setData(endSingle); } catch (_) {}
          }
        }

        if (fatalDisconnectErr) throw fatalDisconnectErr;
        if (congested && attempt < 2) continue;
        if (congested) throw new Error('USB_SINGLE_SYNC_CONGESTED');
        break;
      }
      await this.delay(100);
    }

    /**
     * Safely sends official endMacro (0x07 0xAB 0xCD 0xEF 0x00) and endSingle (0x07 0xFE 0xDC 0xBA 0x00)
     * exit-programming-mode packets to recover a keyboard stuck after an interrupted write.
     */
    async recoverExitProgrammingMode() {
      const endMacro = new Array(65).fill(0);
      endMacro[0] = 7;
      endMacro[1] = 171;
      endMacro[2] = 205;
      endMacro[3] = 239;
      endMacro[4] = 0;

      const endSingle = new Array(65).fill(0);
      endSingle[0] = 7;
      endSingle[1] = 254;
      endSingle[2] = 220;
      endSingle[3] = 186;
      endSingle[4] = 0;

      await this.setData(endMacro);
      await this.delay(35);
      await this.setData(endSingle);
      await this.delay(35);
    }

    /**
     * Exact verbatim Ajazz Factory Reset (0xF0 0xAA)
     */
    async restoreKeyboardFactorySettings() {
      const pkt = new Array(65).fill(0);
      pkt[1] = 240;
      pkt[2] = 170;
      pkt[3] = 0;
      pkt[4] = 0;
      pkt[5] = 0;
      await this.setData(pkt);
      await this.delay(2);
    }
  }

  /**
   * High-level Studio Engine combining Transport + Queued 680K-V6 Protocol
   */
  class AjazzStudioEngine {
    constructor(opts) {
      opts = opts || {};
      this.transport = new TauriHidTransport(opts);
      this.protocol = new Protocol680KV6(this.transport, opts);
      this.firmwareVersion = '';
      this.onStatusChange = null;
      this._connectPromise = null;
    }

    get isConnected() {
      return this.transport.connected;
    }

    async _handleIoError(err) {
      if (isDisconnectError(err, this.transport) && this.transport.connected) {
        await this.disconnect();
      }
    }

    async connect() {
      if (this._connectPromise) return this._connectPromise;
      this._connectPromise = (async () => {
        const ok = await this.transport.connect();
        if (ok) {
          this.firmwareVersion = await this.readFirmwareVersion();
        } else {
          this.firmwareVersion = '';
        }
        if (this.onStatusChange) this.onStatusChange(ok);
        return ok;
      })();
      try {
        return await this._connectPromise;
      } finally {
        this._connectPromise = null;
      }
    }

    async disconnect() {
      await this.transport.disconnect();
      this.firmwareVersion = '';
      if (this.onStatusChange) this.onStatusChange(false);
    }

    async reconnectAndRecover() {
      if (this._connectPromise) {
        try { await this._connectPromise; } catch (_) {}
      }
      const runPromise = this.transport.enqueue(async () => {
        await this.transport.disconnect();
        this.firmwareVersion = '';
        await this.protocol.delay(120);
        const ok = await this.transport.connect();
        if (ok) {
          try {
            await this.protocol.recoverExitProgrammingMode();
            this.firmwareVersion = await this.protocol.getFirmwareVersion();
          } catch (err) {
            await this._handleIoError(err);
          }
        }
        if (this.onStatusChange) this.onStatusChange(this.isConnected);
        return this.isConnected;
      });
      this._connectPromise = runPromise;
      try {
        return await runPromise;
      } finally {
        if (this._connectPromise === runPromise) {
          this._connectPromise = null;
        }
      }
    }

    async readFirmwareVersion() {
      if (!this.isConnected) return '';
      return this.transport.enqueue(async () => {
        const v = await this.protocol.getFirmwareVersion();
        this.firmwareVersion = v;
        return v;
      });
    }

    async setLightMode(cfg) {
      if (!this.isConnected) return false;
      return this.transport.enqueue(async () => {
        try {
          await this.protocol.setLightMode(cfg);
          return true;
        } catch (err) {
          await this._handleIoError(err);
          throw err;
        }
      });
    }

    async syncKeys(profileIdx, layoutKeys, layerKeyInfos, macroProfiles) {
      if (!this.isConnected) return false;
      return this.transport.enqueue(async () => {
        try {
          await this.protocol.setAllKeyDataFromKeyInfos680KV6(
            profileIdx,
            0,
            layoutKeys,
            layerKeyInfos,
            macroProfiles
          );
          return true;
        } catch (err) {
          await this._handleIoError(err);
          throw err;
        }
      });
    }

    async syncProfile(profileIdx, lightCfg, layoutKeys, layerKeyInfos, macroProfiles, opts) {
      if (!this.isConnected) return false;
      const doLight = !opts || opts.syncLight !== false;
      const doKeys = !opts || opts.syncKeys !== false;
      return this.transport.enqueue(async () => {
        try {
          if (doLight) {
            await this.protocol.setLightMode(lightCfg);
          }
          if (doLight && doKeys) {
            // Mandatory official Ajazz EEPROM lighting commit cooldown (66ms + 500ms + safety margin)
            await this.protocol.delay(600);
            this.protocol._lastLightWriteAt = 0;
          }
          if (doKeys) {
            await this.protocol.setAllKeyDataFromKeyInfos680KV6(
              profileIdx,
              0,
              layoutKeys,
              layerKeyInfos,
              macroProfiles
            );
            await this.protocol.delay(200);
          }
          return true;
        } catch (err) {
          await this._handleIoError(err);
          throw err;
        }
      });
    }

    async factoryReset() {
      if (!this.isConnected) return false;
      return this.transport.enqueue(async () => {
        try {
          await this.protocol.restoreKeyboardFactorySettings();
          return true;
        } catch (err) {
          await this._handleIoError(err);
          throw err;
        }
      });
    }

    async startHotplugWatcher(onReconnectNeeded) {
      await this.transport.watchHotplug(
        async () => {
          if (this.isConnected) return;
          const joinedInFlight = Boolean(this._connectPromise);
          const ok = await this.connect();
          if (joinedInFlight) {
            if (!ok && !this.isConnected) {
              const retryOk = await this.connect();
              if (retryOk && onReconnectNeeded) onReconnectNeeded(true);
            }
            return;
          }
          if (ok && onReconnectNeeded) onReconnectNeeded(true);
        },
        async (dev) => {
          if (this.transport.deviceId && dev && dev.id === this.transport.deviceId) {
            await this.disconnect();
            if (onReconnectNeeded) onReconnectNeeded(false);
          }
        }
      );
    }

    dispose() {
      this.transport.dispose();
    }
  }

  const exportsObj = {
    TauriHidTransport,
    Protocol680KV6,
    AjazzStudioEngine
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    root.AjazzEngine = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
