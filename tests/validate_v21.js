const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const base = path.join(root, 'frontend');
const html = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(base, 'style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(base, 'js', 'app.js'), 'utf8');
const engineJs = fs.readFileSync(path.join(base, 'js', 'ajazz-engine.js'), 'utf8');
const dataJs = fs.readFileSync(path.join(base, 'js', 'ak820-data.js'), 'utf8');
const cargoToml = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
const tauriConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const setupCs = fs.readFileSync(path.join(root, 'installer', 'AjazzSetup.cs'), 'utf8');
const uninstallerCs = fs.readFileSync(path.join(root, 'installer', 'AjazzUninstaller.cs'), 'utf8');
const hidRs = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'hid_win.rs'), 'utf8');
const contextPath = path.join(root, 'CONTEXT.md');
const contextMd = fs.existsSync(contextPath) ? fs.readFileSync(contextPath, 'utf8') : '';
const readmePath = path.join(root, 'README.md');
const readmeMd = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
const licensePath = path.join(root, 'LICENSE');
const licenseMd = fs.existsSync(licensePath) ? fs.readFileSync(licensePath, 'utf8') : '';
const DATA = require(path.join(base, 'js', 'ak820-data.js'));

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const jsIds = [...new Set([...appJs.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]))];
const missingIds = jsIds.filter(id => !htmlIds.has(id));
if (missingIds.length) { console.error('MISSING HTML IDs:', missingIds); process.exit(1); }
console.log(`[PASS] All ${jsIds.length} DOM element IDs verified in index.html`);

const htmlI18n = [...new Set([...html.matchAll(/data-i18n="([^"]+)"/g)].map(m => m[1]))];
const jsI18n = [...new Set([...appJs.matchAll(/\bt\('([^']+)'\)/g)].map(m => m[1]))];
const allKeys = [...new Set([...htmlI18n, ...jsI18n])];
const missingId = allKeys.filter(k => DATA.I18N.id[k] === undefined);
const missingEn = allKeys.filter(k => DATA.I18N.en[k] === undefined);
const idDictKeys = Object.keys(DATA.I18N.id);
const enDictKeys = Object.keys(DATA.I18N.en);
const onlyInId = idDictKeys.filter(k => !(k in DATA.I18N.en));
const onlyInEn = enDictKeys.filter(k => !(k in DATA.I18N.id));
if (missingId.length || missingEn.length || onlyInId.length || onlyInEn.length) {
  console.error('I18N PARITY ERROR:', { missingId, missingEn, onlyInId, onlyInEn });
  process.exit(1);
}
console.log(`[PASS] All ${allKeys.length} referenced i18n keys & full ${idDictKeys.length}-key id/en dictionary parity verified`);

const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
if (/backdrop-filter\s*:/i.test(noComments)) { console.error('FOUND backdrop-filter'); process.exit(1); }
if (/JetBrains\s*Mono/i.test(noComments)) { console.error('FOUND JetBrains Mono — must use unified Plus Jakarta Sans'); process.exit(1); }
if (/https?:\/\//i.test(html + css + appJs + engineJs + dataJs)) { console.error('FOUND external URL in frontend'); process.exit(1); }
const keyframesBlocks = [...noComments.matchAll(/@keyframes\s+[^{]+\{[\s\S]*?\n\}/g)].map(m => m[0]);
for (const kb of keyframesBlocks) {
  if (/calc\s*\(\s*var\(--led-opacity\)/i.test(kb)) {
    console.error('FOUND forbidden calc(var(--led-opacity)) in @keyframes');
    process.exit(1);
  }
}
const fontFiles = fs.readdirSync(path.join(base, 'fonts'));
const staleFonts = fontFiles.filter(f => /JetBrains/i.test(f));
if (staleFonts.length) { console.error('STALE UNUSED FONTS FOUND:', staleFonts); process.exit(1); }
console.log('[PASS] Zero GPU blur, unified Plus Jakarta Sans, zero stale JetBrainsMono fonts, zero external URLs across all 5 frontend files, pure GPU @keyframes');

// Version parity across Cargo.toml, tauri.conf.json, AjazzSetup.cs, and index.html
const cargoVerMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);
const setupVerMatch = setupCs.match(/public\s+const\s+string\s+AppVersion\s*=\s*"([^"]+)"/);
const htmlVers = [...html.matchAll(/\bv(\d+\.\d+\.\d+)\b/g)].map(m => m[1]);
const expectedVer = tauriConf.version;
if (!cargoVerMatch || cargoVerMatch[1] !== expectedVer) {
  console.error('VERSION MISMATCH Cargo.toml:', cargoVerMatch && cargoVerMatch[1], 'expected:', expectedVer);
  process.exit(1);
}
if (!setupVerMatch || setupVerMatch[1] !== expectedVer) {
  console.error('VERSION MISMATCH AjazzSetup.cs:', setupVerMatch && setupVerMatch[1], 'expected:', expectedVer);
  process.exit(1);
}
if (htmlVers.length < 1 || htmlVers.some(v => v !== expectedVer)) {
  console.error('VERSION MISMATCH index.html:', htmlVers, 'expected:', expectedVer);
  process.exit(1);
}
if (readmeMd) {
  const readmeVers = [
    ...[...readmeMd.matchAll(/Ajazz_AK820_Monochrome_Setup_v(\d+\.\d+\.\d+)\.exe/g)].map(m => m[1]),
    ...[...readmeMd.matchAll(/\$ver\s*=\s*'(\d+\.\d+\.\d+)'/g)].map(m => m[1])
  ];
  if (readmeVers.some(v => v !== expectedVer)) {
    console.error('VERSION MISMATCH README.md:', readmeVers, 'expected:', expectedVer);
    process.exit(1);
  }
}
const cspStr = tauriConf.app && tauriConf.app.security && tauriConf.app.security.csp;
if (typeof cspStr !== 'string' || !cspStr.includes("default-src 'self'") || !cspStr.includes("script-src 'self'")) {
  console.error('SECURITY ERROR: strict CSP must be enabled in tauri.conf.json!');
  process.exit(1);
}
if (!cargoToml.includes('tauri/custom-protocol') || !/default\s*=\s*\[\s*"custom-protocol"\s*\]/.test(cargoToml)) {
  console.error('RELEASE MODE ERROR: Cargo.toml must enable custom-protocol by default so release binaries do not embed CARGO_MANIFEST_DIR!');
  process.exit(1);
}
console.log(`[PASS] Version parity (${expectedVer}) across Cargo.toml, tauri.conf.json, AjazzSetup.cs, index.html, README.md + strict offline CSP + custom-protocol verified`);

// Hardware table & HID label completeness
if (DATA.EVENT_CODE_TO_HID.IntlBackslash !== 100) {
  console.error('MISSING IntlBackslash -> 100 mapping');
  process.exit(1);
}
const missingLabels = [];
for (const k of DATA.LAYOUT_KEYS) {
  if (!DATA.HID_TO_LABEL[k.code]) missingLabels.push(`LAYOUT:${k.code}`);
}
for (const k of DATA.STANDARD_KEYS) {
  if (!DATA.HID_TO_LABEL[k.code2]) missingLabels.push(`STD:${k.code2}`);
}
for (const k of DATA.EXTRA_FUNCTION_KEYS) {
  if (!DATA.HID_TO_LABEL[k.code2]) missingLabels.push(`EXTRA:${k.code2}`);
}
for (const m of DATA.MULTIMEDIA_KEYS) {
  if (!DATA.HID_TO_LABEL[m.code2]) missingLabels.push(`MEDIA:${m.code2}`);
}
for (const sc of DATA.SHORTCUT_PRESETS) {
  if (!DATA.HID_TO_LABEL[sc.code2]) missingLabels.push(`SC:${sc.code2}`);
}
for (const [ev, hid] of Object.entries(DATA.EVENT_CODE_TO_HID)) {
  if (!DATA.HID_TO_LABEL[hid]) missingLabels.push(`EV:${ev}:${hid}`);
}
if (missingLabels.length) {
  console.error('MISSING HID_TO_LABEL entries:', missingLabels);
  process.exit(1);
}
console.log('[PASS] All HID codes across LAYOUT/STD/MEDIA/SHORTCUT/EVENT_CODE_TO_HID mapped in HID_TO_LABEL');

// Backlight CSS animation coverage
for (const m of DATA.BACKLIGHT_MODES) {
  if (!noComments.includes(`data-anim="${m.anim}"`)) {
    console.error('MISSING CSS data-anim rule for:', m);
    process.exit(1);
  }
}
console.log(`[PASS] All ${DATA.BACKLIGHT_MODES.length} backlight modes have matching CSS data-anim rules`);

// Regression guard: glider & rail span elements must not collapse to inline 0x0
for (const cls of ['\\.detent-glider-inner', '\\.ui-hover-glider', '\\.ui-active-glider', '\\.ui-rail-bar']) {
  const m = noComments.match(new RegExp(cls + '\\s*\\{([^}]+)\\}'));
  if (!m || !/(display\s*:\s*block|position\s*:\s*absolute)/i.test(m[1])) {
    console.error(`MISSING display:block or position:absolute on ${cls} — element can collapse to 0x0!`);
    process.exit(1);
  }
}
console.log('[PASS] Glider & rail span regression guards verified (.detent-glider-inner, .ui-hover-glider, .ui-active-glider, .ui-rail-bar)');

// Regression guard: .header-toast-msg must never shrink to 0px inside width:0 flex body
const toastMsgMatch = noComments.match(/\.header-toast-msg\s*\{([^}]+)\}/);
if (!toastMsgMatch || !/(flex\s*:\s*0\s+0\s+auto|flex-shrink\s*:\s*0)/i.test(toastMsgMatch[1])) {
  console.error('MISSING flex: 0 0 auto / flex-shrink: 0 on .header-toast-msg — toast can collapse to 0px!');
  process.exit(1);
}
console.log('[PASS] Header toast flex-shrink regression guard verified (.header-toast-msg)');

// Regression guard: native SC_KEYMENU deadlock guard, anti-hook mitigation, and UI-ready watchdog handshake
const mainRs = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'main.rs'), 'utf8');
if (!mainRs.includes('safe_wndproc') || !mainRs.includes('SC_KEYMENU')) {
  console.error('MISSING safe_wndproc / SC_KEYMENU deadlock guard in src-tauri/src/main.rs');
  process.exit(1);
}
if (!mainRs.includes('ProcessExtensionPointDisablePolicy')) {
  console.error('MISSING ProcessExtensionPointDisablePolicy mitigation in src-tauri/src/main.rs');
  process.exit(1);
}
if (!mainRs.includes('app_ui_ready') || !appJs.includes("'app_ui_ready'")) {
  console.error('MISSING app_ui_ready handshake between main.rs and app.js');
  process.exit(1);
}
if (mainRs.includes('Ajazz AK820 Studio.exe') || !mainRs.includes('Ajazz AK820 Monochrome.exe')) {
  console.error('STALE EXE NAME in main.rs watchdog — must reference Ajazz AK820 Monochrome.exe!');
  process.exit(1);
}
if (!hidRs.includes('info.product_id != AJAZZ_PRODUCT_ID') || !hidRs.includes('attrs.ProductID != AJAZZ_PRODUCT_ID')) {
  console.error('MISSING strict PID 0x6E81 hardware filter in hid_win.rs!');
  process.exit(1);
}
console.log('[PASS] Native safety guards verified (SC_KEYMENU, ProcessExtensionPointDisablePolicy, app_ui_ready, PID 0x6E81 Rust guard, watchdog exe name)');

// Regression guard: APP_VERSION parity & GitHub privacy checks
const appVerMatch = appJs.match(/const\s+APP_VERSION\s*=\s*'([^']+)'/);
if (!appVerMatch || appVerMatch[1] !== expectedVer) {
  console.error('VERSION MISMATCH app.js APP_VERSION:', appVerMatch && appVerMatch[1], 'expected:', expectedVer);
  process.exit(1);
}
const privacyCorpus = [html, css, appJs, engineJs, dataJs, mainRs, hidRs, setupCs, uninstallerCs, contextMd, readmeMd, licenseMd].join('\n');
if (/(wa\.me\/\d|\b628\d{8,13}\b)/i.test(privacyCorpus)) {
  console.error('PRIVACY LEAK: phone/WhatsApp number found in source or docs!');
  process.exit(1);
}
if (/C:[\\\/]Users[\\\/]/i.test(privacyCorpus)) {
  console.error('PRIVACY LEAK: local C:\\Users\\ path found in source or docs!');
  process.exit(1);
}
if (/(AIza[0-9A-Za-z\-_]{20,}|sk-[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]+)/.test(privacyCorpus)) {
  console.error('PRIVACY LEAK: API key or token pattern found in source or docs!');
  process.exit(1);
}
console.log(`[PASS] APP_VERSION parity (${appVerMatch[1]}) & GitHub privacy guards verified (zero phone/WhatsApp, local C:\\Users paths, or API tokens)`);

// Regression guard: anti-clipping line-height on all text-overflow: ellipsis selectors
const badEllipsis = [];
for (const m of noComments.matchAll(/([^{}]+)\{([^{}]*text-overflow\s*:\s*ellipsis[^{}]*)\}/gi)) {
  const sel = m[1].trim().replace(/\s+/g, ' ');
  const lhMatch = m[2].match(/line-height\s*:\s*([0-9.]+)/i);
  if (lhMatch && parseFloat(lhMatch[1]) < 1.32) {
    badEllipsis.push(`${sel} (line-height: ${lhMatch[1]})`);
  }
}
if (badEllipsis.length) {
  console.error('CLIPPING RISK — ellipsis selectors with line-height < 1.32:', badEllipsis);
  process.exit(1);
}
console.log('[PASS] Anti-clipping line-height guard verified on all text-overflow: ellipsis selectors');

