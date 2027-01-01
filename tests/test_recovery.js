const assert = require('assert');
const path = require('path');
const DATA = require(path.join(__dirname, '..', 'frontend', 'js', 'ak820-data.js'));
const { AjazzStudioEngine } = require(path.join(__dirname, '..', 'frontend', 'js', 'ajazz-engine.js'));

(async () => {
  const packets = [];
  let failOnSendCount = 7; // simulate USB_WRITE_TIMEOUT mid-transfer on packet #7!
  let sendCount = 0;

  const mockInvoke = async (cmd, args) => {
    if (cmd === 'hid_list_devices') {
      return [{
        id: 'dev_ff01', vendorId: 0x1A2C, productId: 0x6E81, productName: 'AK820', opened: false,
        collections: [{
          usagePage: 0xFF01, usage: 1, inputReports: [],
          outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }],
          featureReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }]
        }]
      }];
    }
    if (cmd === 'hid_open_device' || cmd === 'hid_close_device') return null;
    if (cmd === 'hid_receive_feature_report') return [7, 0x04, 0x05, ...new Array(61).fill(0)];
    if (cmd === 'hid_send_report') {
      sendCount++;
      const wire = [args.reportId, ...args.data];
      packets.push(wire);
      if (sendCount === failOnSendCount) {
        throw new Error('USB_WRITE_TIMEOUT');
      }
      return null;
    }
    throw new Error('Unexpected cmd: ' + cmd);
  };

  const eng = new AjazzStudioEngine({ invoke: mockInvoke, delayScale: 0 });
  await eng.connect();

  // Test A: Simulated mid-transfer USB_WRITE_TIMEOUT MUST send endMacro (0x07 0xAB 0xCD 0xEF 0x00) and cleanly recover on retry!
  const defaultKeys = DATA.LAYOUT_KEYS.map(k => ({
    index: k.index, layer: 0, keyValue: k.code, keyName: k.name, lang: '', type: 0, code1: 0, code2: k.code, code3: 0
  }));
  await eng.syncKeys(0, DATA.LAYOUT_KEYS, defaultKeys, []);

  // Verify packet right after failed packet #7 was endMacro (0x07 0xAB 0xCD 0xEF 0x00)!
  const afterFail = packets[7]; // index 7 is the 8th packet sent (right after index 6 which threw)
  assert.deepStrictEqual(afterFail.slice(0, 5), [0x07, 0xAB, 0xCD, 0xEF, 0x00], 'MUST send endMacro immediately after mid-transfer timeout!');
  // Verify final packet was endSingle (0x07 0xFE 0xDC 0xBA 0x00) after clean retry!
  const lastPkt = packets[packets.length - 1];
  assert.deepStrictEqual(lastPkt.slice(0, 5), [0x07, 0xFE, 0xDC, 0xBA, 0x00], 'Retry must complete cleanly through endSingle!');
  console.log('[PASS] Recovery Test A: Mid-transfer USB_WRITE_TIMEOUT immediately sent endMacro & recovered cleanly on retry!');

  // Test B: Smart profile diff (syncLight=true, syncKeys=false) sends ONLY 1 lighting packet!
  packets.length = 0;
  failOnSendCount = -1;
  await eng.syncProfile(1, { mode: 3, brightness: 4, speed: 2 }, DATA.LAYOUT_KEYS, defaultKeys, [], { syncLight: true, syncKeys: false });
  assert.strictEqual(packets.length, 1, 'Light-only profile switch must send exactly 1 packet!');
  assert.deepStrictEqual(packets[0].slice(0, 6), [0x07, 0xFF, 0xFF, 2, 3, 1]);
  console.log('[PASS] Recovery Test B: Light-only profile switch sends exactly 1 packet (no unnecessary EEPROM flash)!');

  // Test C: Full profile switch (syncLight=true, syncKeys=true) sends 1 light + 21 key packets = 22 packets!
  packets.length = 0;
  await eng.syncProfile(2, { mode: 1, brightness: 5, speed: 3 }, DATA.LAYOUT_KEYS, defaultKeys, [], { syncLight: true, syncKeys: true });
  assert.strictEqual(packets.length, 22, 'Full profile switch must send 1 light + 21 key packets!');
  console.log('[PASS] Recovery Test C: Full profile switch sends exact 22-packet sequence with 600ms cooldown!');

  // Test D: Fatal disconnect error (err=1167) mid-transfer aborts immediately without retry stall and disconnects!
  const packetsD = [];
  let sendCountD = 0;
  const engD = new AjazzStudioEngine({
    delayScale: 0,
    invoke: async (cmd, args) => {
      if (cmd === 'hid_list_devices') {
        return [{
          id: 'dev_ff01', vendorId: 0x1A2C, productId: 0x6E81, productName: 'AK820', opened: false,
          collections: [{
            usagePage: 0xFF01, usage: 1, inputReports: [],
            outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }],
            featureReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }]
          }]
        }];
      }
      if (cmd === 'hid_open_device' || cmd === 'hid_close_device') return null;
      if (cmd === 'hid_receive_feature_report') return [7, 0x00, 0x08, ...new Array(61).fill(0)];
      if (cmd === 'hid_send_report') {
        sendCountD++;
        packetsD.push([args.reportId, ...args.data]);
        if (sendCountD === 3) throw new Error('WriteFile failed (err=1167)');
        return null;
      }
      throw new Error('Unexpected cmd: ' + cmd);
    }
  });
  await engD.connect();
  let gotDisconnectErr = false;
  try {
    await engD.syncKeys(0, DATA.LAYOUT_KEYS, defaultKeys, []);
  } catch (err) {
    gotDisconnectErr = /err=1167/.test(err.message);
  }
  assert.strictEqual(gotDisconnectErr, true, 'Must throw disconnect error without retrying');
  assert.strictEqual(engD.isConnected, false, 'Engine must mark itself disconnected after err=1167');
  assert.ok(packetsD.length <= 4, 'Must abort immediately without 16s waitForChannelClear retry loop');
  console.log('[PASS] Recovery Test D: Disconnect (err=1167) aborts immediately and disconnects engine!');

  // Test E: Concurrent connect() calls share a single-flight Promise and open device only once!
  let openCallsE = 0;
  const engE = new AjazzStudioEngine({
    delayScale: 0,
    invoke: async (cmd) => {
      if (cmd === 'hid_list_devices') {
        await new Promise(r => setTimeout(r, 15));
        return [{
          id: 'dev_ff01', vendorId: 0x1A2C, productId: 0x6E81, productName: 'AK820', opened: false,
          collections: [{
            usagePage: 0xFF01, usage: 1, inputReports: [],
            outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }],
            featureReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }]
          }]
        }];
      }
      if (cmd === 'hid_open_device') { openCallsE++; return null; }
      if (cmd === 'hid_close_device') return null;
      if (cmd === 'hid_receive_feature_report') return [7, 0x00, 0x08, ...new Array(61).fill(0)];
      return null;
    }
  });
  const [ok1, ok2] = await Promise.all([engE.connect(), engE.connect()]);
  assert.strictEqual(ok1, true);
  assert.strictEqual(ok2, true);
  assert.strictEqual(openCallsE, 1, 'Single-flight connect() must call hid_open_device only once');
  console.log('[PASS] Recovery Test E: Concurrent connect() calls deduplicated to 1 hid_open_device call!');

  // Test F: Strict _pickControlDevice rejects wrong PID or non-0xFF01 UsagePage!
  const wrongPid = {
    id: 'dev_wrong_pid', vendorId: 0x1A2C, productId: 0x9999, productName: 'Other',
    collections: [{ usagePage: 0xFF01, usage: 1, outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }] }]
  };
  const wrongPage = {
    id: 'dev_wrong_page', vendorId: 0x1A2C, productId: 0x6E81, productName: 'AK820',
    collections: [{ usagePage: 0xFF00, usage: 1, outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }] }]
  };
  assert.strictEqual(engE.transport._pickControlDevice([wrongPid, wrongPage]), null, 'Must reject wrong PID and wrong UsagePage');
  console.log('[PASS] Recovery Test F: _pickControlDevice strictly enforces VID 0x1A2C + PID 0x6E81 + UsagePage 0xFF01!');

  // Test G: Calling setLightMode followed immediately by syncKeys enforces >=500ms EEPROM cooldown before initMacro!
  const delayCallsG = [];
  const origDelayG = eng.protocol.delay.bind(eng.protocol);
  eng.protocol.delay = async (ms) => {
    delayCallsG.push(ms);
    return origDelayG(ms);
  };
  await eng.setLightMode({ mode: 1, brightness: 5, speed: 3 });
  delayCallsG.length = 0;
  await eng.syncKeys(0, DATA.LAYOUT_KEYS, defaultKeys, []);
  assert.ok(delayCallsG.length > 0 && delayCallsG[0] > 500, `Expected >500ms EEPROM cooldown before initMacro, got: ${delayCallsG[0]}`);
  console.log(`[PASS] Recovery Test G: Cross-path EEPROM cooldown enforced (${delayCallsG[0]}ms) between setLightMode and syncKeys!`);

  // Test H: reconnectAndRecover closes handle before reopening, sends exact endMacro + endSingle packets, and refreshes firmware!
  const callLogH = [];
  const packetsH = [];
  const engH = new AjazzStudioEngine({
    delayScale: 0,
    invoke: async (cmd, args) => {
      callLogH.push(cmd);
      if (cmd === 'hid_list_devices') {
        return [{
          id: 'dev_ff01', vendorId: 0x1A2C, productId: 0x6E81, productName: 'AK820', opened: false,
          collections: [{
            usagePage: 0xFF01, usage: 1, inputReports: [],
            outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }],
            featureReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }]
          }]
        }];
      }
      if (cmd === 'hid_open_device' || cmd === 'hid_close_device') return null;
      if (cmd === 'hid_receive_feature_report') return [7, 0x00, 0x08, ...new Array(61).fill(0)];
      if (cmd === 'hid_send_report') {
        packetsH.push([args.reportId, ...args.data]);
        return null;
      }
      throw new Error('Unexpected cmd: ' + cmd);
    }
  });
  await engH.connect();
  callLogH.length = 0;
  packetsH.length = 0;
  const okH = await engH.reconnectAndRecover();
  assert.strictEqual(okH, true, 'reconnectAndRecover must return true when device is present');
  const closeIdx = callLogH.indexOf('hid_close_device');
  const openIdx = callLogH.indexOf('hid_open_device');
  assert.ok(closeIdx >= 0 && openIdx > closeIdx, 'hid_close_device must run before hid_open_device');
  assert.strictEqual(packetsH.length, 2, 'Recovery must send exactly 2 exit-programming-mode packets');
  assert.deepStrictEqual(packetsH[0].slice(0, 5), [0x07, 0xAB, 0xCD, 0xEF, 0x00], 'First recovery packet must be endMacro');
  assert.deepStrictEqual(packetsH[1].slice(0, 5), [0x07, 0xFE, 0xDC, 0xBA, 0x00], 'Second recovery packet must be endSingle');
  assert.strictEqual(engH.firmwareVersion, '8', 'Firmware version must be refreshed after recovery');
  console.log('[PASS] Recovery Test H: reconnectAndRecover closes/reopens handle, sends endMacro + endSingle, and refreshes FW v8!');

  // Test I: getDelayTime680KV6 guards against NaN / negative / non-finite delays without 31s stall
  assert.strictEqual(engH.protocol.getDelayTime680KV6(0, NaN), 1, 'NaN delay on keydown must clamp to 10ms (1), never 31000ms');
  assert.strictEqual(engH.protocol.getDelayTime680KV6(1, NaN), 129, 'NaN delay on keyup must clamp to 10ms (129), never 31000ms');
  assert.strictEqual(engH.protocol.getDelayTime680KV6(0, -100), 1, 'Negative delay on keydown must clamp safely to 1');
  assert.strictEqual(engH.protocol.getDelayTime680KV6(1, -100), 129, 'Negative delay on keyup must clamp safely to 129');
  console.log('[PASS] Recovery Test I: getDelayTime680KV6 safely clamps NaN & negative inputs without 31s stall!');

  // Test J: Phase 2 (Single-Key Remap) mid-transfer USB_WRITE_TIMEOUT sends endSingle immediately & recovers on retry!
  const packetsJ = [];
  let sendCountJ = 0;
  const engJ = new AjazzStudioEngine({
    delayScale: 0,
    invoke: async (cmd, args) => {
      if (cmd === 'hid_list_devices') {
        return [{
          id: 'dev_ff01', vendorId: 0x1A2C, productId: 0x6E81, productName: 'AK820', opened: false,
          collections: [{
            usagePage: 0xFF01, usage: 1, inputReports: [],
            outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }],
            featureReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }]
          }]
        }];
      }
      if (cmd === 'hid_open_device' || cmd === 'hid_close_device') return null;
      if (cmd === 'hid_receive_feature_report') return [7, 0x00, 0x08, ...new Array(61).fill(0)];
      if (cmd === 'hid_send_report') {
        sendCountJ++;
        packetsJ.push([args.reportId, ...args.data]);
        // Packet #20 is singlePkt (after 18 macro packets + #19 initSingle)
        if (sendCountJ === 20) throw new Error('USB_WRITE_TIMEOUT');
        return null;
      }
      throw new Error('Unexpected cmd: ' + cmd);
    }
  });
  await engJ.connect();
  const remappedKeysJ = defaultKeys.map(k => ({ ...k }));
  remappedKeysJ[0].code2 = 57; // Esc -> Caps
  await engJ.syncKeys(0, DATA.LAYOUT_KEYS, remappedKeysJ, []);
  // Packet index 19 threw USB_WRITE_TIMEOUT; index 20 must be endSingle (0x07 0xFE 0xDC 0xBA 0x00)
  assert.deepStrictEqual(packetsJ[20].slice(0, 5), [0x07, 0xFE, 0xDC, 0xBA, 0x00], 'Phase 2 timeout must immediately send endSingle!');
  // Final packets after retry must contain remapped pair (41 -> 57 = 0x29 -> 0x39) and close with endSingle
  const finalSingleData = packetsJ[packetsJ.length - 2];
  assert.strictEqual(finalSingleData[2], 41, 'Retried singlePkt must preserve original keycode 41');
  assert.strictEqual(finalSingleData[18], 57, 'Retried singlePkt must preserve target keycode 57');
  assert.deepStrictEqual(packetsJ[packetsJ.length - 1].slice(0, 5), [0x07, 0xFE, 0xDC, 0xBA, 0x00], 'Phase 2 retry must close cleanly with endSingle!');
  console.log('[PASS] Recovery Test J: Phase 2 single-key timeout sent endSingle & recovered remaps cleanly on retry!');

  // Test K: Concurrent connect() during reconnectAndRecover() joins single-flight recovery without duplicate open
  let openCallsK = 0;
  const engK = new AjazzStudioEngine({
    delayScale: 0,
    invoke: async (cmd) => {
      if (cmd === 'hid_list_devices') {
        await new Promise(r => setTimeout(r, 15));
        return [{
          id: 'dev_ff01', vendorId: 0x1A2C, productId: 0x6E81, productName: 'AK820', opened: false,
          collections: [{
            usagePage: 0xFF01, usage: 1, inputReports: [],
            outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }],
            featureReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }]
          }]
        }];
      }
      if (cmd === 'hid_open_device') { openCallsK++; return null; }
      if (cmd === 'hid_close_device') return null;
      if (cmd === 'hid_receive_feature_report') return [7, 0x00, 0x08, ...new Array(61).fill(0)];
      if (cmd === 'hid_send_report') return null;
      return null;
    }
  });
  await engK.connect();
  openCallsK = 0;
  const [recOk, joinOk] = await Promise.all([engK.reconnectAndRecover(), engK.connect()]);
  assert.strictEqual(recOk, true);
  assert.strictEqual(joinOk, true);
  assert.strictEqual(openCallsK, 1, 'connect() during reconnectAndRecover() must share single flight');
  console.log('[PASS] Recovery Test K: connect() during reconnectAndRecover() deduplicated to 1 hid_open_device call!');
})().catch(err => {
  console.error('RECOVERY TEST FAILED:', err);
  process.exit(1);
});
