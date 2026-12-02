// Builds the support report, and the ways to get it to us.

import { CONFIG } from './config.js?v=1796247051';
import { CLI_KEYS } from './receiver.js?v=1796247051';
import { installedVersions } from './firmware.js?v=1796247051';
import { stateWord, formatUptime } from './checks.js?v=1796247051';
import { classifyChanged } from './settings.js?v=1796247051';
import { fmtRate } from './battery.js?v=1796247051';
import { tiltWord, fmtSpan, hasTilt, lastTiltState, tiltTimeline } from './tilt.js?v=1796247051';

// The lines both report formats share for one tilt test.
function tiltLines(run, snap) {
  const s = run.summary;
  const pre = run.pre || {};
  const out = [];
  out.push(['Before', `tilt state ${pre.state ?? 'not reported'}${pre.state !== null && pre.state !== undefined ? ` (${tiltWord(pre.state)})` : ''}, Tilt Compensation ${pre.enabled === null || pre.enabled === undefined ? 'not reported' : pre.enabled ? 'on' : 'off'}, antenna height ${pre.antennaHeight ?? '-'} mm`]);
  if (s?.answered) {
    const spans = (o, word) => Object.entries(o).map(([k, v]) => `${word(k)} ${fmtSpan(v)}`).join(', ');
    out.push(['Watched', `${fmtSpan(s.seconds)}${run.cut ? `, ended early because ${run.cut}` : run.stopped ? ', finished by hand' : ''}`]);
    out.push(['Position', s.fixKnown ? spans(s.fixSeconds, (k) => k) : 'not reported during the test']);
    out.push(['Tilt', spans(s.tiltSeconds, (k) => tiltWord(+k))]);
    const step = (at, word) => (at === null ? `${word} not reached` : `${word} after ${fmtSpan(at)}`);
    out.push(['Steps', `${step(s.firstFixAt, 'RTK FIX')}; ${step(s.firstRockedAt, 'first step')}; ${step(s.firstOnAt, 'tilt on')}${s.drops ? `; dropped ${s.drops} time${s.drops > 1 ? 's' : ''} (${(s.dropList || []).map((d) => `at ${fmtSpan(d.at)} with ${d.fix || 'the fix not read'}`).join(', ')})` : ''}`]);
  }
  const versions = snap ? installedVersions(snap).map((v) => `${v.subsystem} ${v.version || '(unknown)'}`).join(', ') : '';
  if (versions) out.push(['Versions', versions]);
  return out;
}

export function buildReport({ snap, findings, log, problem, contact, fw }) {
  const L = [];
  const line = (s = '') => L.push(s);
  const kv = (k, v) => line(`${(k + ':').padEnd(26)}${v === null || v === undefined || v === '' ? '-' : v}`);
  const unit = snap?.header ? `${snap.header.brand} ${snap.header.product}` : 'unknown unit';

  line(`${CONFIG.siteName} report`);
  line('='.repeat(60));
  kv('Created', new Date().toISOString());
  kv('Page version', CONFIG.siteVersion);
  kv('Browser', navigator.userAgent);
  kv('Connection', snap?.linkKind === 'sim' ? 'SIMULATED UNIT (not real hardware)' : snap?.via === 'ble' ? 'Bluetooth Low Energy (command channel)' : 'USB serial');
  if (snap && hasTilt(snap)) kv('Tilt', tiltWord(lastTiltState(snap)));
  if (snap?.notRead?.length) kv('Not read over Bluetooth', snap.notRead.join(', '));
  line();
  line('Problem description');
  line('-'.repeat(60));
  line(problem?.trim() ? problem.trim() : '(not filled in)');
  if (contact?.trim()) kv('Contact', contact.trim());
  line();

  if (!snap) {
    line('No unit was read. The console log is below.');
  } else {
    line('Unit');
    line('-'.repeat(60));
    kv('Product', unit);
    kv('Main firmware', snap.header?.version);
    kv('Mode', snap.header?.mode);
    kv('Bluetooth', snap.header?.bluetooth === 'Off' ? 'Off' : `${snap.header?.bluetooth || '-'} as ${snap.header?.bluetoothName || '-'}`);
    kv('Device id', snap.cli?.deviceId?.value);
    kv('Bluetooth id', snap.cli?.bluetoothId?.value);
    kv('Restarted on connect', snap.rebootSeen ? 'yes' : 'no');
    line();
    line('Firmware');
    line('-'.repeat(60));
    for (const v of installedVersions(snap)) kv(`${v.subsystem} (${v.chip})`, v.version || '(unknown)');
    if (fw) kv('Firmware list', `${fw.url} (${fw.loadedAt.toISOString()})`);
    line();
    line('System status');
    line('-'.repeat(60));
    const s = snap.system;
    if (s) {
      kv('Battery', s.battery !== null ? `${s.battery}% / ${s.voltage} V` : s.fuelGauge);
      kv('microSD', s.microSd);
      kv('Display', s.display);
      kv('Bluetooth radio', s.bluetooth ? `${s.bluetooth} (${s.serial}) ${s.bluetoothConnected ? 'connected' : 'not connected'}` : null);
      kv('Uptime', s.uptimeSeconds !== undefined ? `${formatUptime(s.uptimeSeconds)} (resets: ${s.resets})` : null);
      kv('NTRIP client', s.ntripClient);
      for (const srv of s.ntripServers) kv(`NTRIP server ${srv.index}`, srv.status);
      kv('Parser filtered', s.parserFiltered ? `${s.parserFiltered.nmea} NMEA / ${s.parserFiltered.rtcm} RTCM / ${s.parserFiltered.ubx} UBX` : null);
      for (const o of s.other) line(`  ${o}`);
    } else line(snap.via === 'ble' ? '(not available over Bluetooth)' : '(not read)');
    line();
    line('GNSS receiver');
    line('-'.repeat(60));
    kv('Chip', snap.gnss?.chip);
    kv('Version line', snap.gnss?.versionLine);
    kv('Module id', snap.gnss?.moduleId);
    line();
    line('Live position (last lines seen)');
    line('-'.repeat(60));
    const live = snap.live.filter((l) => l.kind !== 'battery').slice(-6);
    if (!live.length) line('(none printed while watching)');
    for (const l of live) {
      if (l.kind === 'rover') line(`  ${stateWord(l.state)}  accuracy ${l.accuracy === null || l.accuracy === undefined || /no fix/i.test(l.state || '') ? '-' : `${l.accuracy} ${l.units}`}  SIV ${l.siv}`);
      else line(`  ${l.state}  SIV ${l.siv}`);
    }
    line();
    line('Settings read');
    line('-'.repeat(60));
    for (const [key, label] of CLI_KEYS) {
      const v = snap.cli?.[key];
      if (!v) continue;
      kv(label, v.error ? `(${v.error})` : v.value);
    }
    line();
    if (snap.batteryTests?.length) {
      line('Battery test');
      line('-'.repeat(60));
      for (const run of snap.batteryTests) {
        const p = run.plugged;
        line(`${run.charger} (${run.startedAt}, connected over ${run.link === 'usb' ? 'USB' : 'Bluetooth'})`);
        line(`  Result:        ${run.verdict.title}`);
        if (run.verdict.detail) line(`                 ${run.verdict.detail}`);
        const v2 = (v) => (v === null || v === undefined ? '-' : v.toFixed(2));
        if (run.baseline?.answered) line(`  On battery:    ${fmtRate(run.baseline.rate)}, ${run.baseline.percentEnd}%, ${v2(run.baseline.voltageEnd)} V (${run.baseline.seconds} s)`);
        if (p?.answered) line(`  With charger:  ${fmtRate(p.rate)}, ${p.percentStart}% to ${p.percentEnd}%, ${v2(p.voltageStart)} to ${v2(p.voltageEnd)} V (${p.seconds} s)`);
        const t0 = (run.samples.baseline[0] || run.samples.plugged[0])?.t || 0;
        const row = (tag, s) => line(`    ${tag} +${String(Math.round((s.t - t0) / 1000)).padStart(3)} s  ${String(s.percent ?? '-').padStart(3)}%  ${s.voltage === null ? '-' : s.voltage.toFixed(2)} V  ${s.rate === null ? 'rate not reported' : `${s.rate}%/hr`}`);
        for (const s of run.samples.baseline) row('battery', s);
        for (const s of run.samples.plugged) row('charger', s);
      }
      line();
    }
    if (snap.tiltTests?.length) {
      line('Tilt test');
      line('-'.repeat(60));
      for (const run of snap.tiltTests) {
        line(`${run.startedAt}, connected over ${run.link === 'usb' ? 'USB' : 'Bluetooth'}`);
        line(`  Result:        ${run.verdict.title}`);
        if (run.verdict.detail) line(`                 ${run.verdict.detail}`);
        for (const [k, v] of tiltLines(run, snap)) line(`  ${`${k}:`.padEnd(14)} ${v}`);
        for (const c of run.summary?.changes || []) {
          line(`    +${String(c.at).padStart(4)} s  tilt ${c.tilt ?? '-'} ${tiltWord(c.tilt).padEnd(16)} ${(c.fix || 'position not reported').padEnd(10)}${c.siv !== null && c.siv !== undefined ? `  SIV ${c.siv}` : ''}`);
        }
      }
      line();
    }
    const ch = classifyChanged(snap);
    line(`Changed settings (compared with ${ch.hasFactoryList ? `the ${ch.model} factory values` : "the firmware's defaults for this receiver; no confirmed factory list for this model"})`);
    line('-'.repeat(60));
    if (!ch.supported) line(`(${ch.error})`);
    else if (!ch.changed.length) line('(none)');
    else for (const r of ch.changed) {
      line(`  ${r.label} [${r.name}] = ${r.value}${r.def ? `   (factory: ${r.def})` : ''}`);
      if (r.why) line(`      ${r.why}`);
    }
    line();
    if (ch.shipped.length) {
      line('Factory values the unit also lists');
      line('-'.repeat(60));
      for (const r of ch.shipped) line(`  ${r.label} [${r.name}] = ${r.value}`);
      line();
    }
    if (snap.errors.length) {
      line('Readings that failed');
      line('-'.repeat(60));
      for (const e of snap.errors) line(`  ${e}`);
      line();
    }
  }

  line('Findings');
  line('-'.repeat(60));
  if (!findings?.length) line('(no check was run)');
  for (const f of findings || []) {
    line(`[${f.level.toUpperCase().padEnd(4)}] ${f.title}`);
    if (f.detail) line(`       ${f.detail}`);
  }
  line();
  line('Console log (what the unit printed, oldest first)');
  line('-'.repeat(60));
  const tail = (log || []).slice(-1500);
  for (const e of tail) {
    const t = new Date(e.t).toISOString().slice(11, 23);
    const text = e.dir === 'tx' ? `> ${JSON.stringify(e.text)}` : e.text;
    line(`${t} ${maskLogSecrets(text)}`);
  }
  line();
  line('Raw snapshot (JSON)');
  line('-'.repeat(60));
  line(JSON.stringify(stripSecrets(snap), null, 1));
  return L.join('\n');
}

const SECRET_RE = /(PW|Password|Token|Key|ClientID)$/i;
function maskSecret(name, value) {
  return SECRET_RE.test(name) && value ? '(hidden)' : value;
}
function maskLogSecrets(text) {
  return text.replace(/(\$SPLST,[^,]*(?:PW|Password|Token|Key|ClientID),[^,]*,)[^*]*/gi, '$1(hidden)');
}
function stripSecrets(snap) {
  if (!snap) return null;
  const copy = JSON.parse(JSON.stringify(snap));
  if (copy.changed?.rows) for (const r of copy.changed.rows) r.value = maskSecret(r.name, r.value);
  if (copy.cli) for (const k of Object.keys(copy.cli)) if (SECRET_RE.test(k) && copy.cli[k].value) copy.cli[k].value = '(hidden)';
  return copy;
}

export function reportFileName(snap, ext = 'txt') {
  const who = (snap?.header?.bluetoothName || snap?.header?.product || 'unit').replace(/[^A-Za-z0-9-]+/g, '-');
  const d = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  return `SparkPNT-report-${who}-${d}.${ext}`;
}

export function downloadFile(name, content, type = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
export const downloadText = downloadFile;

// ---- Branded HTML report -----------------------------------------------------

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let logoCache = null;
async function logoSvg() {
  if (logoCache !== null) return logoCache;
  try {
    const res = await fetch('assets/sparkpnt-logo-black.svg');
    logoCache = res.ok ? await res.text() : '';
  } catch { logoCache = ''; }
  return logoCache;
}

// A self-contained page: SparkPNT header, summary, findings, versions, status, settings,
// then the console log and raw data folded away, and the plain-text report at the end for support.
export async function buildReportHtml(inputs) {
  const { snap, findings, problem, contact } = inputs;
  const text = buildReport(inputs);
  const logo = await logoSvg();
  const h = snap?.header || {};
  const unit = h.product ? `${h.brand} ${h.rtkPrefix ? 'RTK ' : ''}${h.product}` : 'Unknown unit';
  const live = (snap?.live || []).filter((l) => l.kind !== 'battery').slice(-1)[0];
  const fix = live ? (live.kind === 'rover' ? stateWord(live.state) : live.state) : '-';
  const acc = live && live.kind === 'rover' && !/no fix/i.test(live.state || '') && live.accuracy !== null && live.accuracy !== undefined ? `${live.beyond ? '> ' : ''}${live.accuracy} ${live.units}` : '-';
  const batt = snap?.cli?.batteryLevelPercent?.value ?? snap?.system?.battery;
  const when = new Date();
  const marks = { ok: '✓', info: 'i', warn: '!', bad: '×', note: '·' };
  const rowsKv = (pairs) => pairs.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
  const versions = snap ? installedVersions(snap).map((v) => `<tr><th>${esc(v.subsystem)} (${esc(v.chip)})</th><td>${esc(v.version || '(unknown)')}</td></tr>`).join('') : '';
  const s = snap?.system;
  const status = s ? rowsKv([
    ['Battery', s.battery !== null ? `${s.battery}% / ${s.voltage} V` : s.fuelGauge],
    ['microSD', s.microSd], ['Display', s.display],
    ['Bluetooth radio', s.bluetooth ? `${s.bluetooth} (${s.serial}) ${s.bluetoothConnected ? 'connected' : 'not connected'}` : null],
    ['Uptime', s.uptimeSeconds !== undefined ? `${formatUptime(s.uptimeSeconds)} (resets: ${s.resets})` : null],
    ['NTRIP client', s.ntripClient],
    ['Parser filtered', s.parserFiltered ? `${s.parserFiltered.nmea} NMEA / ${s.parserFiltered.rtcm} RTCM / ${s.parserFiltered.ubx} UBX` : null],
  ]) : '';
  const ch = snap ? classifyChanged(snap) : null;
  const battery = (snap?.batteryTests || []).map((run) => {
    const p = run.plugged;
    const v2 = (v) => (v === null || v === undefined ? '-' : v.toFixed(2));
    const nums = p?.answered ? `${p.percentStart}% to ${p.percentEnd}%, ${v2(p.voltageStart)} to ${v2(p.voltageEnd)} V` : '-';
    return `<tr><th>${esc(run.charger)}<small class="why plain">${esc(new Date(run.startedAt).toLocaleString())}, over ${run.link === 'usb' ? 'USB' : 'Bluetooth'}</small></th>`
      + `<td>${esc(run.baseline?.answered ? fmtRate(run.baseline.rate) : '-')}</td><td>${esc(p?.answered ? fmtRate(p.rate) : '-')}</td><td>${esc(nums)}</td>`
      + `<td><b>${esc(run.verdict.title)}</b>${run.verdict.detail ? `<small class="why plain">${esc(run.verdict.detail)}</small>` : ''}</td></tr>`;
  }).join('');
  const tilt = (snap?.tiltTests || []).map((run) => `<table><tr><th>Result</th><td><b>${esc(run.verdict.title)}</b>${run.verdict.detail ? `<small class="why plain">${esc(run.verdict.detail)}</small>` : ''}</td></tr>`
    + `<tr><th>When</th><td>${esc(new Date(run.startedAt).toLocaleString())}, over ${run.link === 'usb' ? 'USB' : 'Bluetooth'}</td></tr>`
    + `${rowsKv(tiltLines(run, snap))}</table>${tiltTimeline(run)}`).join('');
  const changed = (ch?.changed || []).map((r) => `<tr><th>${esc(r.label)}<code>${esc(r.name)}</code>${r.why ? `<small class="why">${esc(r.why)}</small>` : ''}</th><td>${esc(r.value)}</td><td>${esc(r.def ?? '-')}</td></tr>`).join('');
  const shipped = (ch?.shipped || []).map((r) => `<tr><th>${esc(r.label)}<code>${esc(r.name)}</code></th><td>${esc(r.value)}</td></tr>`).join('');
  const changedLead = !ch ? '' : !ch.supported ? '' : ch.hasFactoryList
    ? `Compared with how a ${ch.model} leaves the factory.`
    : `Compared with the firmware's defaults for this receiver. No confirmed factory list for the ${ch.model || 'unit'} yet, so a few of these may be values the unit ships with.`;
  const settings = CLI_KEYS.map(([key, label]) => { const v = snap?.cli?.[key]; return v ? `<tr><th>${esc(label)}</th><td>${esc(v.error ? `(${v.error})` : v.value)}</td></tr>` : ''; }).join('');
  const findingItems = (findings || []).map((f) => `<li class="${f.level}"><span class="mark">${marks[f.level] || ''}</span><div><b>${esc(f.title)}</b>${f.detail ? `<p>${esc(f.detail)}</p>` : ''}</div></li>`).join('');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>SparkPNT support report: ${esc(unit)}</title>
<style>
body{margin:0;font:15px/1.45 Roboto,Arial,sans-serif;color:#333;background:#fff}
main{max-width:860px;margin:0 auto;padding:28px 24px 48px}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;border-bottom:1px solid #D9D9D9;padding-bottom:16px;margin-bottom:24px}
header svg,header img{height:26px;width:auto}
header .t{font:600 14px Archivo,Arial,sans-serif;color:#171717;letter-spacing:.08em;text-transform:uppercase}
h1,h2{font-family:Archivo,Arial,sans-serif;font-weight:600;color:#171717;line-height:1.1;margin:0 0 8px}
h1{font-size:30px}h2{font-size:18px;margin-top:28px}
.muted{color:#737373}
.card{background:#FAFAFA;border-radius:14px;padding:18px 20px;margin:18px 0}
.stats{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-top:12px}
.stats div{font:600 17px Archivo,Arial,sans-serif;color:#171717}
.stats small{display:block;font:500 10px Roboto,Arial,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#737373;margin-bottom:2px}
.problem{white-space:pre-wrap;background:#FFDDBF;border-radius:12px;padding:14px 16px}
ul.findings{list-style:none;padding:0;margin:0}
ul.findings li{display:flex;gap:12px;align-items:flex-start;padding:10px 12px;border-radius:10px;background:#FAFAFA;margin-bottom:6px}
ul.findings li.warn{background:#FFFBEB}ul.findings li.bad{background:#FFF1F2}
ul.findings .mark{flex:0 0 24px;height:24px;border-radius:50%;color:#fff;display:grid;place-items:center;font-weight:700;font-size:13px;background:#B45309}
ul.findings li.ok .mark{background:#4D7C0F}ul.findings li.bad .mark{background:#BE123C}ul.findings li.note .mark{background:#737373}
ul.findings p{margin:2px 0 0;font-size:14px}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #EEE;vertical-align:top}
th{width:38%;font-weight:500;color:#171717}
.changed th{width:50%}.changed code{display:block;font:12px Consolas,Menlo,monospace;color:#737373;word-break:break-all}
.changed .why{display:block;margin-top:3px;font-size:13px;font-weight:400;color:#B45309}
.changed .why.plain{color:#737373}.battery th{width:22%}
.changed .head{font:500 10px Roboto,Arial,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#737373}
details{margin-top:18px}summary{cursor:pointer;font-weight:500;color:#171717}
pre{background:#171717;color:#E6E6E6;border-radius:10px;padding:14px;font:12px/1.4 Consolas,Menlo,monospace;overflow:auto;white-space:pre-wrap;word-break:break-all;max-height:520px}
footer{margin-top:36px;border-top:1px solid #D9D9D9;padding-top:12px;font-size:12px;color:#737373}
@media print{details{display:block}details[open] pre{max-height:none}.noprint{display:none}}
@media (max-width:600px){.stats{grid-template-columns:repeat(2,1fr)}}
</style></head><body><main>
<header>${logo || '<span class="t">SparkPNT</span>'}<span class="t">Device Support Report</span></header>
<h1>${esc(unit)}</h1>
<p class="muted">${esc(when.toLocaleString())} · ${esc(h.version ? `firmware ${h.version}` : '')}${h.bluetoothName ? ` · ${esc(h.bluetoothName)}` : ''}${snap?.linkKind === 'sim' ? ' · SIMULATED UNIT' : snap?.via === 'ble' ? ' · read over Bluetooth' : ''}</p>
<div class="card"><div class="stats">
<div><small>Mode</small>${esc((h.mode || '-').toUpperCase())}</div>
<div><small>Fix</small>${esc(fix)}</div>
<div><small>Satellites</small>${esc(live ? live.siv : '-')}</div>
<div><small>Accuracy</small>${esc(acc)}</div>
<div><small>Battery</small>${esc(batt !== undefined && batt !== null ? `${batt}%` : '-')}</div>
${snap && hasTilt(snap) ? `<div><small>Tilt</small>${esc(tiltWord(lastTiltState(snap)))}</div>` : ''}
</div></div>
<h2>Problem Description</h2>
<div class="problem">${esc(problem?.trim() || '(not filled in)')}</div>
${contact?.trim() ? `<p class="muted">Contact: ${esc(contact.trim())}</p>` : ''}
<h2>Changed Settings</h2>
${changedLead ? `<p class="muted">${esc(changedLead)}</p>` : ''}
<table class="changed">${changed ? `<tr><th class="head">Setting</th><td class="head">This Unit</td><td class="head">Factory</td></tr>${changed}` : `<tr><td>${esc(!ch ? '(not read)' : !ch.supported ? `(${ch.error})` : 'Nothing has been changed. Every setting is at its factory value.')}</td></tr>`}</table>
${shipped ? `<details><summary>Factory values the unit also lists (${ch.shipped.length})</summary><table class="changed">${shipped}</table></details>` : ''}
<h2>Findings</h2>
<ul class="findings">${findingItems || '<li><div>(no check was run)</div></li>'}</ul>
${battery ? `<h2>Battery Test</h2>
<table class="changed battery"><tr><th class="head">Charger</th><td class="head">On Battery</td><td class="head">With Charger</td><td class="head">Level And Voltage</td><td class="head">Result</td></tr>${battery}</table>` : ''}
${tilt ? `<h2>Tilt Test</h2>${tilt}` : ''}
<h2>Firmware</h2>
<table>${versions || '<tr><td>(not read)</td></tr>'}</table>
<h2>System Status</h2>
<table>${status || `<tr><td>${snap?.via === 'ble' ? `(not available over Bluetooth: ${esc((snap.notRead || []).join(', '))})` : '(not read)'}</td></tr>`}</table>
<details><summary>All settings read</summary><table>${settings}</table></details>
<details><summary>Console log and raw data (for SparkPNT support)</summary><pre>${esc(text)}</pre></details>
<footer>Made with the SparkPNT Device Support page (v${esc(CONFIG.siteVersion)}). Send this file to ${esc(CONFIG.supportEmail)}. Passwords and keys are blanked out.</footer>
</main></body></html>`;
}

export function emailSummary({ snap, findings, problem, fileName }) {
  const unit = snap?.header ? `${snap.header.brand} ${snap.header.product} ${snap.header.version || ''}`.trim() : 'my unit';
  const subject = `Support request: ${unit}${snap?.header?.bluetoothName ? ` (${snap.header.bluetoothName})` : ''}`;
  const lines = [];
  lines.push('Hello SparkPNT,');
  lines.push('');
  lines.push(problem?.trim() ? problem.trim() : 'Problem: (describe what happens)');
  lines.push('');
  lines.push(`Unit: ${unit}`);
  const worry = (findings || []).filter((f) => f.level !== 'ok').slice(0, 6);
  if (worry.length) {
    lines.push('The support page found:');
    for (const f of worry) lines.push(`- ${f.title}`);
  }
  lines.push('');
  lines.push(`The full report file ${fileName} is attached.`);
  lines.push('');
  return { subject, body: lines.join('\n') };
}

export function mailtoUrl({ subject, body }) {
  return `mailto:${encodeURIComponent(CONFIG.supportEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export async function shareReport(name, text, title) {
  if (!navigator.share) return false;
  const file = new File([text], name, { type: 'text/plain' });
  if (navigator.canShare && !navigator.canShare({ files: [file] })) return false;
  await navigator.share({ files: [file], title, text: title });
  return true;
}
