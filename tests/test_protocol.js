const assert = require('assert');
const path = require('path');

const DATA = require(path.join(__dirname, '..', 'frontend', 'js', 'ak820-data.js'));
const { AjazzStudioEngine } = require(path.join(__dirname, '..', 'frontend', 'js', 'ajazz-engine.js'));

const toHex = (pkt) => pkt.map((b) => b.toString(16).padStart(2, '0')).join('');

// Verified 680K-V6 golden 64-byte wire packets ([reportId, ...63_bytes])
const EMPTY_MACRO_PACKET = '0788000000000000'.repeat(8);
const EMPTY_SINGLE_PACKET = '0799000000000000'.repeat(8);
const MACRO_START_PACKET = '0701234567' + '00'.repeat(59);
const MACRO_END_PACKET = '07abcdef' + '00'.repeat(60);
const SINGLE_START_PACKET = '0776543210' + '00'.repeat(59);
const SINGLE_END_PACKET = '07fedcba' + '00'.repeat(60);

const EXPECTED_LIGHT_PACKETS = [
  '07ffff000103' + '00'.repeat(58),
  '07ffff020300' + '00'.repeat(58),
  '07ffff030401' + '00'.repeat(58),
  '07ffff040002' + '00'.repeat(58),
  '07ffff050103' + '00'.repeat(58),
  '07ffff060204' + '00'.repeat(58),
  '07ffff070300' + '00'.repeat(58),
  '07ffff080401' + '00'.repeat(58),
  '07ffff090002' + '00'.repeat(58),
  '07ffff0a0103' + '00'.repeat(58),
  '07ffff0b0204' + '00'.repeat(58),
  '07ffff0c0300' + '00'.repeat(58),
  '07ffff0d0401' + '00'.repeat(58),
  '07ffff0e0002' + '00'.repeat(58),
  '07ffff0f0103' + '00'.repeat(58),
  '07ffff100204' + '00'.repeat(58),
  '07ffff110300' + '00'.repeat(58),
  '07ffff120401' + '00'.repeat(58),
  '07ffff130002' + '00'.repeat(58)
];

const EXPECTED_FULL_SYNC_PACKETS = [
  MACRO_START_PACKET,
  '078800004d03040107880485052a05b4078806650681000007880000000000000788000000000000078800000000000007880000000000000788000000000000',
  '07880000000000000788000000000000078800000000000007884b01e001e101078829012981e1810788e0810000000007880000000000000788000000000000',
  '078800000000000007880000000000000788000000000000078800000000000007880000000000000788000000004e010788e301070107810788e38100000000',
  ...new Array(13).fill(EMPTY_MACRO_PACKET),
  MACRO_END_PACKET,
  SINGLE_START_PACKET,
  '07994c4a390000000799000000000000079949ea2900000007990000000000000799000000000000079900000000000007990000000000000799000000000000',
  SINGLE_END_PACKET
];

const EXPECTED_RESET_PACKETS = [
  MACRO_START_PACKET,
  ...new Array(16).fill(EMPTY_MACRO_PACKET),
  MACRO_END_PACKET,
  SINGLE_START_PACKET,
  EMPTY_SINGLE_PACKET,
  SINGLE_END_PACKET
];

const EXPECTED_FACTORY_RESET_PACKETS = [
  '07f0aa' + '00'.repeat(61)
];

function createMockStack() {
  const newPackets = [];

  // Mock Tauri invoke matching real Win32 AK820 hid_list_devices output (col03=0xFF00, col07=0xFF01)
  const mockDevices = [
    {
      id: 'dev_ff00',
      vendorId: 0x1A2C,
      productId: 0x6E81,
      productName: 'AK820',
      opened: false,
      collections: [{
        usagePage: 0xFF00, usage: 1,
        inputReports: [{ reportId: 0, items: [{ reportSize: 8, reportCount: 1 }] }],
        outputReports: [],
        featureReports: []
      }]
    },
    {
      id: 'dev_ff01',
      vendorId: 0x1A2C,
      productId: 0x6E81,
      productName: 'AK820',
      opened: false,
      collections: [{
        usagePage: 0xFF01, usage: 1,
        inputReports: [],
        outputReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }],
        featureReports: [{ reportId: 7, items: [{ reportSize: 8, reportCount: 63 }] }]
      }]
    }
  ];

  const mockInvoke = async (cmd, args) => {
    if (cmd === 'hid_list_devices') return mockDevices;
    if (cmd === 'hid_open_device') return null;
    if (cmd === 'hid_close_device') return null;
    if (cmd === 'hid_send_report') {
      assert.strictEqual(args.id, 'dev_ff01', 'Must write only to UsagePage 0xFF01');
      assert.strictEqual(args.reportId, 7, 'ReportID must be 7');
      assert.strictEqual(args.data.length, 63, 'Payload must be exactly 63 bytes');
      // Wire packet = [reportId, ...63_bytes] = 64 bytes
      newPackets.push([args.reportId, ...args.data]);
      return null;
    }
    if (cmd === 'hid_receive_feature_report') {
      return [7, 0x04, 0x05, ...new Array(61).fill(0)]; // version = 0x0405 = 1029
    }
    throw new Error('Unexpected cmd: ' + cmd);
  };

  const engine = new AjazzStudioEngine({ invoke: mockInvoke, delayScale: 0 });
  return { engine, newPackets };
}

(async () => {
  const { engine, newPackets } = createMockStack();

  // Test 1: Device selection & auto-connect & firmware version
  const connected = await engine.connect();
  assert.strictEqual(connected, true, 'Engine must connect');
  assert.strictEqual(engine.transport.deviceId, 'dev_ff01', 'Must pick 0xFF01 device');
  assert.strictEqual(engine.firmwareVersion, '1029', 'Firmware version must match');
  console.log('[PASS] Test 1: Device selection (0xFF01), auto-connect & firmware version =', engine.firmwareVersion);

  // Test 2: All 19 backlight modes + brightness/speed combos
  for (const m of DATA.BACKLIGHT_MODES) {
    const cfg = { mode: m.value, brightness: (m.value % 5) + 1, speed: ((m.value + 2) % 5) + 1 };
    await engine.setLightMode(cfg);
  }
  assert.strictEqual(newPackets.length, 19);
  assert.deepStrictEqual(newPackets.map(toHex), EXPECTED_LIGHT_PACKETS, 'All 19 lighting packets must match golden 680K-V6 vectors!');
  console.log('[PASS] Test 2: All 19 lighting modes match golden 680K-V6 vectors (19 x 64B)');
  newPackets.length = 0;

  // Test 3: Full 21-packet key remap + multimedia + shortcuts + macros
  const layerKeys = DATA.LAYOUT_KEYS.map((k) => ({
    index: k.index, layer: 0, keyValue: k.code, keyName: k.name,
    lang: '', type: 0, code1: 0, code2: k.code, code3: 0
  }));
  // Remap Del (code 76) -> Insert (73)
  const delPos = DATA.LAYOUT_KEYS.findIndex((k) => k.code === 76);
  layerKeys[delPos].code2 = 73;
  // Remap Caps (code 57) -> Esc (41)
  const capsPos = DATA.LAYOUT_KEYS.findIndex((k) => k.code === 57);
  layerKeys[capsPos].code2 = 41;
  // Remap Home (code 74) -> Volume + (234)
  const homePos = DATA.LAYOUT_KEYS.findIndex((k) => k.code === 74);
  layerKeys[homePos].code2 = 234;
  // Shortcut on PgUp (code 75) -> Ctrl+Shift+Esc (code1=3, code2=41)
  const pgupPos = DATA.LAYOUT_KEYS.findIndex((k) => k.code === 75);
  layerKeys[pgupPos] = { ...layerKeys[pgupPos], type: 1, code1: 3, code2: 41, keyName: 'Ctrl+Shift+Esc' };
  // Shortcut on PgDn (code 78) -> Win+D (code1=8, code2=7)
  const pgdnPos = DATA.LAYOUT_KEYS.findIndex((k) => k.code === 78);
  layerKeys[pgdnPos] = { ...layerKeys[pgdnPos], type: 1, code1: 8, code2: 7, keyName: 'Win+D' };
  // Macro on End (code 77) -> macro index 0 with varied delays (5ms, 50ms, 500ms, 2000ms, 5000ms)
  const endPos = DATA.LAYOUT_KEYS.findIndex((k) => k.code === 77);
  layerKeys[endPos] = { ...layerKeys[endPos], type: 2, code1: 0, code2: 0, keyName: 'TestMacro' };

  const macros = [{
    name: 'TestMacro',
    count: 3,
    list: [
      { type: 2, action: 1, code: 4, delay: 5 },
      { type: 2, action: 2, code: 4, delay: 50 },
      { type: 2, action: 1, code: 5, delay: 500 },
      { type: 2, action: 2, code: 5, delay: 2000 },
      { type: 2, action: 1, code: 6, delay: 5000 },
      { type: 2, action: 2, code: 6, delay: 10 }
    ]
  }];

  await engine.syncKeys(0, DATA.LAYOUT_KEYS, layerKeys, macros);

  assert.strictEqual(newPackets.length, 21, '680K-V6 full key sync must send exactly 21 packets');
  assert.deepStrictEqual(newPackets.map(toHex), EXPECTED_FULL_SYNC_PACKETS, 'All 21 key/macro/shortcut packets must match golden 680K-V6 vectors!');
  console.log('[PASS] Test 3: Full 21-packet Remap + Media + Shortcut + Macro match golden vectors (21 x 64B)');
  newPackets.length = 0;

  // Test 4: Empty reset (all keys restored to default)
  const defaultKeys = DATA.LAYOUT_KEYS.map((k) => ({
    index: k.index, layer: 0, keyValue: k.code, keyName: k.name,
    lang: '', type: 0, code1: 0, code2: k.code, code3: 0
  }));
  await engine.syncKeys(0, DATA.LAYOUT_KEYS, defaultKeys, []);
  assert.strictEqual(newPackets.length, 21);
  assert.deepStrictEqual(newPackets.map(toHex), EXPECTED_RESET_PACKETS, 'Reset 21 packets must match golden 680K-V6 vectors!');
  console.log('[PASS] Test 4: Reset all keys 21-packet sequence matches golden vectors');
  newPackets.length = 0;

  // Test 5: Factory Reset
  await engine.factoryReset();
  assert.strictEqual(newPackets.length, 1);
  assert.strictEqual(newPackets[0][0], 0x07);
  assert.strictEqual(newPackets[0][1], 0xF0);
  assert.strictEqual(newPackets[0][2], 0xAA);
  assert.deepStrictEqual(newPackets.map(toHex), EXPECTED_FACTORY_RESET_PACKETS, 'Factory reset packet must match golden vector!');
  console.log('[PASS] Test 5: Factory Reset (0x07 0xF0 0xAA) matches golden vector');

  // Test 6: Validate all 82 keys (including Del) & 105 standard keys & 12 extra F-keys & 20 media keys & 20 shortcuts
  assert.strictEqual(DATA.LAYOUT_KEYS.length, 82);
  assert.strictEqual(DATA.STANDARD_KEYS.length, 105);
  assert.strictEqual(DATA.EXTRA_FUNCTION_KEYS.length, 12);
  assert.strictEqual(DATA.MULTIMEDIA_KEYS.length, 20);
  assert.strictEqual(DATA.SHORTCUT_PRESETS.length, 20);
  console.log('[PASS] Test 6: All hardware tables validated (82 AK820 keys, 105 std, 12 F13-F24, 20 media, 20 shortcuts, 19 lights)');

  console.log('\nALL 680K-V6 GOLDEN VECTOR PROTOCOL TESTS PASSED 100%!');
})().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
