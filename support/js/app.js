// Page wiring: connect, check, console, report, firmware.

import { CONFIG } from './config.js?v=1797614810';
import { SerialLink } from './link.js?v=1797614810';
import { BleLink } from './ble.js?v=1797614810';
import { SimLink } from './sim.js?v=1797614810';
import { Receiver, NoAnswerError, sleep, spFrame } from './receiver.js?v=1797614810';
import { runChecks, stateWord } from './checks.js?v=1797614810';
import { classifyChanged } from './settings.js?v=1797614810';
import { CHARGERS, samplePhase, summarize, judge, fmtRate } from './battery.js?v=1797614810';
import { hasTilt, tiltReading, readTilt, watchTilt, summarizeTilt, judgeTilt, judgeReading, tiltWord, fmtSpan, lastTiltState, tiltTimeline } from './tilt.js?v=1797614810';
import {
  loadFirmwareList, latestMain, latestFor, rowVersion, fileUrl, downloadBinary, crc32, flashMain, loadEsptool,
  installedVersions, mainVersionOf, compareMain, compareSubsystem,
} from './firmware.js?v=1797614810';
import { buildReport, buildReportHtml, reportFileName, downloadFile, emailSummary, mailtoUrl } from './report.js?v=1797614810';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const state = {
  link: null, rx: null, port: null, snap: null, findings: [], fw: null, fwError: null,
  busy: false, tab: 'check', liveTimer: null, sim: null, expectingRestart: false,
  batteryTests: [], battBaseline: null, battStop: false, battPlug: null,
  tiltTests: [], tiltStop: false, simTilt: null, bleFilter: null,
  tiltNow: null, tiltPolledAt: 0, tiltPollBusy: false,
};

const isBle = () => !!state.rx?.direct;

// ---------------------------------------------------------------------------
// Setup

function init() {
  window.__support = state; // for debugging from the browser console
  $('#site-version').textContent = `v${CONFIG.siteVersion}`;
  for (const id of ['#footer-mail', '#support-mail']) {
    $(id).href = `mailto:${CONFIG.supportEmail}`;
    $(id).textContent = CONFIG.supportEmail;
  }

  const params = new URLSearchParams(location.search);
  state.sim = params.get('sim');
  state.simTilt = params.get('tilt');
  const bleOk = BleLink.supported() || !!state.sim;
  const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || params.get('phone') === '1';
  // On a phone the page never touches the serial API: the cable path is not offered there.
  const serialOk = SerialLink.supported() && !(phone && bleOk);

  if (!SerialLink.supported() && !state.sim) {
    const h = $('#browser-hint');
    h.classList.remove('hidden');
    if (bleOk) {
      h.innerHTML = phone
        ? 'Phones cannot open USB ports, but this browser can connect over <b>Bluetooth</b>: use Connect Over Bluetooth. The cable needs a computer running Chrome or Edge.'
        : 'This browser cannot open USB ports, but it can connect over <b>Bluetooth</b>: use Connect Over Bluetooth. For the cable use <b>Chrome</b> or <b>Edge</b> on a computer.';
    } else {
      h.innerHTML = phone
        ? 'Phones and tablets cannot open USB serial ports, so this page needs a laptop or desktop computer running <b>Chrome</b> or <b>Edge</b>. Android Chrome can connect over Bluetooth.'
        : 'This browser cannot open USB ports or Bluetooth. Please use <b>Chrome</b> or <b>Edge</b> on a computer (Windows, macOS, Linux or ChromeOS).';
    }
    $('#btn-connect').disabled = true;
  }
  if (state.sim) {
    $('#btn-connect').textContent = `Connect The Simulated ${state.sim.toUpperCase()}`;
    $('#btn-connect-ble').textContent = `Simulated ${state.sim.toUpperCase()} Over Bluetooth`;
  }
  if (bleOk) {
    $('#btn-connect-ble').classList.remove('hidden');
    $('#ble-hint').classList.remove('hidden');
  }
  if (phone && bleOk) phoneMode();
  $('#btn-ble-any').addEventListener('click', (e) => { e.preventDefault(); connectBle('all'); });

  $('#btn-connect').addEventListener('click', () => connect(false));
  $('#btn-connect-ble').addEventListener('click', connectBle);
  $('#btn-connect-any').addEventListener('click', (e) => { e.preventDefault(); connect(true); });
  $('#btn-connect-known').addEventListener('click', connectKnown);
  if (serialOk && !state.sim) {
    navigator.serial.getPorts().then((ports) => {
      if (ports.length) $('#btn-connect-known').classList.remove('hidden');
    }).catch(() => {});
  }
  $('#btn-disconnect').addEventListener('click', disconnect);
  $('#btn-recheck').addEventListener('click', () => runCheck());
  for (const c of CHARGERS) { const o = document.createElement('option'); o.textContent = c; $('#batt-charger').appendChild(o); }
  $('#btn-batt-start').addEventListener('click', () => runBatteryTest());
  $('#btn-batt-stop').addEventListener('click', () => { state.battStop = true; if (state.battPlug) state.battPlug(); });
  $('#btn-batt-next').addEventListener('click', () => { if (state.battPlug) state.battPlug(); });
  $('#btn-tilt-start').addEventListener('click', () => runTiltTest());
  $('#btn-tilt-stop').addEventListener('click', () => { state.tiltStop = true; });
  $$('#tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $$('.key').forEach((b) => b.addEventListener('click', () => quickKey(b.dataset.key)));
  $('#term-form').addEventListener('submit', onTermSubmit);
  $('#term-clear').addEventListener('click', () => { $('#term').textContent = ''; });
  $('#setting-form').addEventListener('submit', onSettingSubmit);
  $('#problem').addEventListener('input', refreshReport);
  $('#contact').addEventListener('input', refreshReport);
  $('#btn-download').addEventListener('click', onDownload);
  $('#btn-email').addEventListener('click', onEmail);
  $('#btn-copy').addEventListener('click', onCopy);
  $$('input[name=fw-pick]').forEach((r) => r.addEventListener('change', updateFlashButton));
  $('#btn-flash').addEventListener('click', onFlash);
  $('#btn-wifi-update').addEventListener('click', onWifiUpdate);
  $('#wifi-ssid').addEventListener('input', (e) => { e.target.dataset.touched = '1'; });
  $('#fw-banner-btn').addEventListener('click', () => {
    $('#usb-update').scrollIntoView({ behavior: 'smooth', block: 'start' });
    onFlash();
  });
  $('#nav-drivers').addEventListener('click', () => { $('#drivers').open = true; });
  initConfirm();

  renderManualLinks();
  loadFirmwareList().then((fw) => { state.fw = fw; if (state.snap) { rerunChecks(); } renderVersions(); })
    .catch((e) => { state.fwError = e; renderVersions(); });

  if (serialOk) {
    navigator.serial.addEventListener('disconnect', (ev) => {
      if (state.port && ev.target === state.port) onLinkLost('The cable was unplugged.');
    });
  }
}

// A phone connects over Bluetooth. Chrome on Android does offer a serial port list, but wired
// serial is not confirmed for these units on a phone, so the cable steps and button are left out.
function phoneMode() {
  document.body.classList.add('phone');
  $('#hero-eyebrow').textContent = 'Check Your Unit Over Bluetooth';
  $('#hero-title').innerHTML = 'Power On Your Unit.<br>We Will Take A Look.';
  $('#hero-lede').textContent = 'Connect a SparkPNT receiver (TX2, Torch, FP series) or a SparkFun RTK unit to this phone over Bluetooth. This page reads the unit\'s status, points out anything that looks wrong, and prepares a report you can send to us.';
  const steps = [
    ['Power the unit on', 'Keep it within a few steps of this phone.'],
    ['Close your survey app', 'The unit talks to one app at a time over Bluetooth.'],
    ['Pick the unit\'s name', 'It starts with SparkPNT or SparkFun, followed by the model.'],
  ];
  $$('#hero-steps li').forEach((li, i) => { li.querySelector('b').textContent = steps[i][0]; li.querySelector('small').textContent = steps[i][1]; });
  $('#btn-connect-ble').classList.remove('ghost');
  $('#btn-connect-ble').classList.add('primary');
  $('#phone-hint').classList.remove('hidden');
  // Search for the unit's own Bluetooth service, so Android filters the scan. A search by name
  // makes Chrome handle every Bluetooth device in range, which freezes it in a crowded place.
  state.bleFilter = 'svc';
  $('#ble-not-listed').classList.remove('hidden');
  $('#works-in').textContent = 'Works in Chrome on Android. Everything runs in your browser; nothing leaves this phone until you send the report.';
}

// ---------------------------------------------------------------------------
// Connect and disconnect

function attach(link, port, rx = null) {
  state.link = link;
  state.port = port;
  // A second Receiver on the same link would print every console line twice.
  state.rx = rx || new Receiver(link);
  state.rx.onLog(appendTerm);
  link.onClose((e) => onLinkLost(e ? 'The connection dropped.' : 'The port closed.'));
  $('#view-connect').classList.add('hidden');
  $('#view-device').classList.remove('hidden');
  const ble = isBle();
  $('#dev-kind').textContent = link.sim || link.kind === 'sim' ? `Simulated Unit${ble ? ' Over Bluetooth' : ''}` : ble ? 'Connected Over Bluetooth' : 'Connected Over USB';
  $('#dev-name').textContent = 'Reading the unit';
  $('#dev-sub').textContent = '';
  applyLinkMode(ble);
  renderChanged();
  state.batteryTests = []; state.battBaseline = null;
  renderBattery();
  state.tiltTests = [];
  state.tiltNow = null;
  renderTilt();
  startLiveCard();
}

// What the page can offer differs by link: the menu console and the USB flash need the cable.
function applyLinkMode(ble) {
  $$('#progress-steps li')[0].textContent = ble ? 'Connecting over Bluetooth' : 'Unit restarting and opening its menu';
  $('#console-intro').classList.toggle('hidden', ble);
  $('#console-ble-note').classList.toggle('hidden', !ble);
  $$('.keyrow').forEach((row, i) => { if (i === 0) row.classList.toggle('hidden', ble); });
  $$('.key').forEach((b) => { if (['rover', 'base', 'bt-on'].includes(b.dataset.key)) b.classList.toggle('hidden', ble); });
  $('.where').classList.toggle('hidden', ble);
  $('#term-in').placeholder = ble ? 'Type a $SP command, for example $SPGET,minElev, and press Enter' : 'Type a menu choice or a $SP command and press Enter';
  $('#usb-update-block').classList.toggle('hidden', ble);
  $('#usb-update-ble').classList.toggle('hidden', !ble);
  $('#fw-banner-btn').classList.toggle('hidden', ble);
  renderWifiIntro(ble, state.snap ? installedVersions(state.snap) : []);
}

// The WiFi update section names the parts this unit actually has. Before a unit is read,
// or on firmware that does not list its chips, it stays generic.
function renderWifiIntro(ble, rows) {
  const has = (s) => rows.some((v) => v.subsystem === s);
  const gnss = rows.find((v) => v.subsystem === 'GNSS');
  const parts = [gnss?.chip ? `the ${gnss.chip} receiver` : 'the GNSS receiver'];
  const words = ['Receiver'];
  if (has('LoRa')) { parts.push('the LoRa radio'); words.push('Radio'); }
  if (has('IMU')) { parts.push('the tilt sensor'); words.push('Tilt'); }
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  const title = words.length > 1 ? `${words.slice(0, -1).join(', ')} And ${words[words.length - 1]} Firmware` : 'Receiver Firmware';
  const cap = list.charAt(0).toUpperCase() + list.slice(1);
  $('#wifi-update-title').textContent = ble ? 'Firmware Over WiFi' : title;
  $('#wifi-update-intro').textContent = ble
    ? `The unit itself fetches and installs anything newer over WiFi: ${list}, and the main firmware when the unit runs a release build. Give it a 2.4 GHz network. The unit restarts when it is done and this page reconnects.`
    : `${cap} ${parts.length > 1 ? 'are' : 'is'} updated by the unit itself over WiFi. Give it a 2.4 GHz network and this page asks the unit to fetch and install whatever is newer. The unit restarts when it is done.`;
}

async function connectBle(mode) {
  const err = $('#connect-error');
  err.classList.add('hidden');
  const btn = $('#btn-connect-ble');
  btn.disabled = true;
  try {
    let link;
    let device;
    if (state.sim) {
      link = new SimLink(state.sim, 'ble', state.simTilt);
      device = await link.requestPort();
    } else {
      link = new BleLink();
      device = await link.requestDevice(mode === 'all' ? 'all' : state.bleFilter);
      btn.textContent = `Connecting to ${device.name || 'the unit'}`;
      await sleep(0);
    }
    await link.open(device);
    attach(link, device);
    await runCheck();
  } catch (e) {
    if (e && e.name === 'NotFoundError') {
      err.classList.remove('hidden');
      err.innerHTML = '<b>No unit was picked.</b> The unit must be powered on with Bluetooth on, and not connected to a phone app at the same time. Its name starts with SparkPNT or SparkFun.';
      if (e.message && !/cancel/i.test(e.message)) err.innerHTML += ` <span class="muted">(${e.message})</span>`;
      return;
    }
    err.classList.remove('hidden');
    if (e && e.name === 'NoCommandService') err.textContent = e.message;
    else if (e && /GATT|connect|disconnected/i.test(e.message || '')) err.innerHTML = `<b>Could not connect over Bluetooth</b> (${e.message}). Move closer, make sure no phone app is connected to the unit, and try again. If it keeps failing, use the USB cable.`;
    else err.textContent = `Could not connect: ${e.message || e}`;
  } finally {
    btn.disabled = false;
    btn.textContent = state.sim ? `Simulated ${state.sim.toUpperCase()} Over Bluetooth` : 'Connect Over Bluetooth';
  }
}

async function connect(allPorts) {
  const err = $('#connect-error');
  err.classList.add('hidden');
  try {
    let link;
    let port;
    if (state.sim) {
      link = new SimLink(state.sim, 'usb', state.simTilt);
      port = await link.requestPort();
    } else {
      link = new SerialLink();
      port = await link.requestPort(allPorts);
    }
    await link.open(port, CONFIG.consoleBaud);
    attach(link, port);
    await runCheck();
  } catch (e) {
    if (e && e.name === 'NotFoundError') { $('#not-listed').classList.remove('hidden'); return; } // chooser closed
    err.classList.remove('hidden');
    if (e && /Failed to open|already open|in use|Access denied/i.test(e.message)) {
      err.innerHTML = '<b>The port is busy.</b> Another program (a terminal, the firmware uploader, a GNSS tool) has it open. Close that program and try again.';
    } else {
      err.textContent = `Could not connect: ${e.message || e}`;
    }
    $('#not-listed').classList.remove('hidden');
  }
}

// Try every port this page was allowed to use before, and keep the first one that opens its menu.
async function connectKnown() {
  const err = $('#connect-error');
  err.classList.add('hidden');
  const ports = await navigator.serial.getPorts();
  if (!ports.length) { err.classList.remove('hidden'); err.textContent = 'No port has been allowed yet. Use Connect A Unit first.'; return; }
  const btn = $('#btn-connect-known');
  btn.disabled = true;
  const tried = [];
  try {
    for (const port of ports) {
      const link = new SerialLink();
      try {
        await link.open(port, CONFIG.consoleBaud);
      } catch (e) {
        tried.push(/open|busy|denied|in use/i.test(e.message) ? 'one port is busy in another program' : e.message);
        continue;
      }
      const rx = new Receiver(link);
      let header = null;
      try { header = await rx.openMenu(20000); } catch { /* silent port */ }
      if (!header) {
        tried.push('one port gave no answer');
        await link.close();
        continue;
      }
      attach(link, port, rx);
      for (const e of rx.log) appendTerm(e);
      await runCheck();
      return;
    }
    err.classList.remove('hidden');
    err.innerHTML = `<b>No unit answered on the ports used before</b> (${[...new Set(tried)].join('; ')}). Check that the unit is on, then try again or use Connect A Unit to pick a port.`;
    $('#not-listed').classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

async function disconnect() {
  if (state.rx && state.link?.connected) {
    // Best effort, bounded: a Torch whose console has gone quiet must not block the disconnect.
    const tidy = (async () => {
      try { await state.rx.restoreLoraTimeout(); } catch { /* ignore */ }
      try { await state.rx.exitMenu(); } catch { /* ignore */ }
    })();
    await Promise.race([tidy, sleep(15000)]);
  }
  if (state.link) await state.link.close();
  stopLiveCard();
  state.link = null; state.rx = null; state.port = null; state.snap = null; state.findings = [];
  $('#view-device').classList.add('hidden');
  $('#view-connect').classList.remove('hidden');
  $('#term').textContent = '';
  $('#findings').innerHTML = '';
  $('#findings-ok').innerHTML = '';
  $('#findings-summary').textContent = 'Waiting for the first check.';
  $('#where').textContent = 'nowhere yet';
}

function onLinkLost(why) {
  if (!state.link) return;
  if (state.expectingRestart) return; // the unit was asked to restart; afterRestart reconnects
  stopLiveCard();
  const d = $('#device-error');
  d.classList.remove('hidden');
  d.innerHTML = `<b>Connection lost.</b> ${why} The readings below stay available; reconnect to run the check again.`;
  state.link = null; state.rx = null; state.port = null;
  setBusy(false);
  $('#btn-recheck').disabled = true;
  $('#btn-disconnect').textContent = 'Back To Start';
  $('#btn-disconnect').onclick = () => location.reload();
}

// ---------------------------------------------------------------------------
// Check

// The progress list shows four stages; each label the check reports maps onto one.
const STAGE_OF = [
  [/Opening the configuration menu|Asking the unit over Bluetooth/, 0],
  [/Keeping the console awake|Reading system status|Reading the GNSS receiver|Reading the firmware menu|Reading status and versions/, 1],
  [/Reading settings/, 2],
  [/Closing the menu|Watching the position/, 3],
];

function setBusy(on, text = '', { quiet = false } = {}) {
  state.busy = on;
  $('#progress').classList.toggle('hidden', !on || quiet);
  if (on && !quiet) setStage(text);
  $('#btn-batt-start').disabled = on;
  $('#btn-tilt-start').disabled = on;
  $$('.key').forEach((b) => { b.disabled = on; });
  $('#btn-recheck').disabled = on;
  updateFlashButton();
  $('#btn-wifi-update').disabled = on;
}

function setStage(text) {
  let stage = -1;
  for (const [re, n] of STAGE_OF) if (re.test(text)) stage = n;
  const items = $$('#progress-steps li');
  const listed = stage >= 0;
  $('#progress-steps').classList.toggle('hidden', !listed);
  if (listed) {
    items.forEach((li, i) => {
      li.classList.toggle('done', i < stage);
      li.classList.toggle('active', i === stage);
    });
    $('#progress-text').textContent = stage === 0
      ? (isBle() ? 'Reading over Bluetooth takes about half a minute.' : 'Connecting restarts the unit; the whole check takes about a minute.')
      : text;
  } else {
    $('#progress-text').textContent = text;
  }
}

async function runCheck() {
  if (!state.rx || state.busy) return;
  const d = $('#device-error');
  d.classList.add('hidden');
  setBusy(true, isBle() ? 'Asking the unit over Bluetooth' : 'Opening the configuration menu');
  try {
    state.snap = await (isBle() ? state.rx.bleCheck((t) => setStage(t)) : state.rx.fullCheck((t) => setStage(t)));
    state.snap.batteryTests = state.batteryTests;
    state.snap.tiltTests = state.tiltTests;
    state.tiltNow = lastTiltState(state.snap);
    rerunChecks();
    renderDeviceCard();
  } catch (e) {
    if (e instanceof NoAnswerError) {
      explainNoAnswer();
    } else {
      d.classList.remove('hidden');
      d.textContent = `The check stopped: ${e.message}. The Console tab shows what the unit printed.`;
    }
  } finally {
    setBusy(false);
  }
}

function explainNoAnswer() {
  const d = $('#device-error');
  d.classList.remove('hidden');
  const link = state.link;
  const rx = link.rxBytes;
  let html;
  if (isBle()) {
    html = '<b>The unit is connected but did not answer.</b> Usually a phone app (for example SparkPNT Link) holds its command channel, or the unit is still starting. Close the app, wait ten seconds and press Run Check Again. If it keeps happening, use the USB cable.';
  } else if (rx > 100 && link.nonPrintable > rx / 8) {
    html = '<b>This looks like the GNSS data port, not the console.</b> The unit shows two ports; disconnect and pick the other <i>USB-Enhanced-SERIAL</i> entry.';
  } else if (rx > 100) {
    html = '<b>The unit is sending data but did not open its menu.</b> If the lines in the Console tab start with $G, this is the GNSS data port: disconnect and pick the other port. Otherwise try Run Check Again.';
  } else {
    html = `<b>Nothing came back from the unit.</b> Check that it is powered on, that the cable carries data (not a charge-only cable), and that you picked the port ending in B. On Windows an unknown device in Device Manager means a driver is missing: see <a href="#drivers" id="err-drivers">Driver Help</a>.`;
  }
  d.innerHTML = html;
  const dl = $('#err-drivers');
  if (dl) dl.addEventListener('click', () => { $('#drivers').open = true; $('#view-connect').classList.remove('hidden'); });
  $('#findings-summary').textContent = 'No check could be run.';
}

function rerunChecks() {
  if (!state.snap) return;
  state.findings = runChecks(state.snap, state.fw);
  renderFindings();
  renderTilt();
  renderVersions();
  refreshReport();
}

function renderDeviceCard() {
  const s = state.snap;
  if (!s) return;
  const h = s.header || {};
  $('#dev-name').textContent = h.product ? `${h.brand} ${h.rtkPrefix ? 'RTK ' : ''}${h.product}` : 'Unknown unit';
  const parts = [];
  if (h.version) parts.push(`Firmware ${h.version}`);
  if (h.bluetoothName) parts.push(h.bluetoothName);
  else if (s.cli?.deviceName?.value) parts.push(s.cli.deviceName.value);
  $('#dev-sub').textContent = parts.join(' | ');
  $('#dev-mode').textContent = (h.mode || '-').toUpperCase();
  updateLiveCard();
}

function startLiveCard() {
  stopLiveCard();
  state.liveTimer = setInterval(updateLiveCard, 1000);
}
function stopLiveCard() { if (state.liveTimer) clearInterval(state.liveTimer); state.liveTimer = null; }

function updateLiveCard() {
  const rx = state.rx;
  if (!rx) return;
  const rover = rx.lastLive('rover');
  const base = rx.lastLive('base');
  const batt = rx.lastLive('battery');
  const last = rover && base ? (rover.t > base.t ? rover : base) : rover || base;
  if (last && Date.now() - last.t < 30000) {
    $('#dev-fix').textContent = last.kind === 'rover' ? stateWord(last.state) : last.state;
    $('#dev-siv').textContent = last.siv;
    const noFix = /no fix/i.test(last.state || '');
    $('#dev-acc').textContent = last.kind === 'rover' && !noFix && last.accuracy !== null && last.accuracy !== undefined ? `${last.beyond ? '> ' : ''}${last.accuracy} ${last.units}` : '-';
    if (last.kind === 'base') $('#dev-mode').textContent = last.state;
  }
  const s = state.snap;
  const pct = batt?.percent ?? (s?.cli?.batteryLevelPercent?.value ? +s.cli.batteryLevelPercent.value : s?.system?.battery);
  if (pct !== undefined && pct !== null && !Number.isNaN(pct)) $('#dev-batt').textContent = `${pct}%`;
  const w = $('#where');
  if (w) w.textContent = rx.where;
  // Tilt, on models that have it. Over Bluetooth the page asks again every few seconds; over
  // the cable that would hold the unit's menu open, so the value is from the last check or test.
  const tilts = !!s && hasTilt(s);
  $('#dev-tilt-box').classList.toggle('hidden', !tilts);
  if (tilts) {
    $('#dev-tilt').textContent = tiltWord(state.tiltNow);
    // Before the Tilt Test: say so when the unit has no RTK FIX, and what to do about it.
    const fixNow = last && last.kind === 'rover' && Date.now() - last.t < 30000 ? stateWord(last.state) : null;
    const warn = !state.busy && !!fixNow && fixNow !== 'RTK FIX';
    $('#tilt-fix-warn').classList.toggle('hidden', !warn);
    if (warn) {
      $('#tilt-fix-warn').textContent = `The unit shows ${fixNow} right now, and tilt needs RTK FIX. ${isBle()
        ? 'Switch on the base radio, or connect NTRIP on the unit, so corrections reach it.'
        : 'Connect your survey app to the unit over Bluetooth and start NTRIP, so corrections reach it.'} You can press Start now: the test waits for RTK FIX before its clock starts.`;
    }
    if (isBle() && !state.busy && !state.tiltPollBusy && Date.now() - state.tiltPolledAt > 5000 && Date.now() - (rx.lastWriteAt || 0) > 90000) pollTilt();
  }
}

const MARKS = { ok: '✓', info: 'i', warn: '!', bad: '×' };
const MARK_TEXT = { ok: 'fine', info: 'note', warn: 'needs attention', bad: 'problem' };

function findingCard(x) {
  const el = document.createElement('div');
  el.className = `finding ${x.level}`;
  el.innerHTML = `<div class="mark" aria-hidden="true">${MARKS[x.level]}</div><div><h4></h4><p></p></div>`;
  el.querySelector('h4').innerHTML = `<span class="sr-only">${MARK_TEXT[x.level]}: </span>`;
  el.querySelector('h4').appendChild(document.createTextNode(x.title));
  el.querySelector('p').textContent = x.detail || '';
  if (x.action) {
    const b = document.createElement('button');
    b.className = 'btn small';
    b.textContent = x.action.label;
    b.addEventListener('click', () => runAction(x.action));
    el.appendChild(b);
  }
  return el;
}

function renderFindings() {
  const box = $('#findings');
  const okBox = $('#findings-ok');
  box.innerHTML = '';
  okBox.innerHTML = '';
  const f = state.findings;
  const notes = f.filter((x) => x.level === 'note');
  const attention = f.filter((x) => x.level === 'bad' || x.level === 'warn' || x.level === 'info');
  const fine = f.filter((x) => x.level === 'ok');
  const worry = attention.filter((x) => x.level !== 'info').length;

  const sum = $('#findings-summary');
  if (!f.length) sum.textContent = 'Nothing to report.';
  else if (!worry) sum.textContent = `Everything we checked looks fine.${attention.length ? ` ${attention.length} note${attention.length > 1 ? 's' : ''} below.` : ''}`;
  else sum.textContent = `${worry} thing${worry > 1 ? 's' : ''} to look at, ${fine.length} fine.`;

  const next = attention.find((x) => x.next);
  $('#next-action').classList.toggle('hidden', !next);
  if (next) $('#next-action').textContent = `Next step: ${next.next}`;

  $('#attention-title').classList.toggle('hidden', !attention.length);
  for (const x of attention) box.appendChild(findingCard(x));

  $('#findings-fine').classList.toggle('hidden', !fine.length);
  $('#fine-title').textContent = `Looks Fine (${fine.length})`;
  for (const x of fine) okBox.appendChild(findingCard(x));

  $('#findings-notes').textContent = notes.length
    ? notes.map((x) => (x.title + (x.detail ? `. ${x.detail}` : '')).replace(/\.\s*$/, '')).join('. ') + '.'
    : '';

  const dot = worry ? '<span class="dot" role="img" aria-label="needs attention"></span>' : '';
  $('#tabs button[data-tab=check]').innerHTML = `Check${dot}`;
  renderChanged();
}

// ---------------------------------------------------------------------------
// Battery test: does the unit take charge from a given power source?

function battSeconds(key) {
  const s = CONFIG.batteryTest[key];
  return state.link?.sim ? Math.max(3, Math.round(s / 20)) : s;
}

function renderBattery() {
  const ble = isBle();
  $('#batt-intro').textContent = ble
    ? 'Shows whether the unit takes charge. Unplug the charger, press Start, and plug it in when the page asks. It takes about five minutes.'
    : 'Shows whether the unit takes charge from this computer, which powers it through the USB cable. It takes about three minutes. To test a wall charger, connect over Bluetooth instead.';
  $('#batt-charger-row').classList.toggle('hidden', !ble);
  $('#btn-batt-start').textContent = state.batteryTests.length ? (ble ? 'Test Another Charger' : 'Run The Battery Test Again') : 'Start Battery Test';
  const box = $('#batt-results');
  box.innerHTML = '';
  for (const run of [...state.batteryTests].reverse()) {
    const p = run.plugged;
    const bits = [];
    if (p?.answered) {
      if (p.percentStart !== null) bits.push(`Level ${p.percentStart}% to ${p.percentEnd}%`);
      if (p.voltageStart !== null) bits.push(`voltage ${p.voltageStart.toFixed(2)} to ${p.voltageEnd.toFixed(2)} V`);
      if (run.baseline?.answered && run.baseline.rate !== null) bits.push(`on battery alone ${fmtRate(run.baseline.rate)}`);
    }
    const card = findingCard({ level: run.verdict.level, title: `${run.charger}: ${run.verdict.title}`, detail: run.verdict.detail });
    if (bits.length) { const s = document.createElement('p'); s.className = 'fine'; s.textContent = `${bits.join(', ')}.`; card.querySelector('div:last-child').appendChild(s); }
    box.appendChild(card);
  }
}

function battStep(title, text) {
  $('#batt-step').textContent = title;
  $('#batt-step-text').textContent = text;
  $('#batt-bar').style.width = '0%';
}

function battShow(s, fraction) {
  $('#batt-bar').style.width = `${Math.round(fraction * 100)}%`;
  $('#batt-now-level').textContent = s.percent === null ? '-' : `${s.percent}%`;
  $('#batt-now-volt').textContent = s.voltage === null ? '-' : `${s.voltage.toFixed(2)} V`;
  $('#batt-now-rate').textContent = s.rate === null ? 'Not Reported' : fmtRate(s.rate);
}

async function runBatteryTest() {
  if (!state.rx || state.busy) return;
  const ble = isBle();
  const rx = state.rx;
  const charger = ble ? $('#batt-charger').value : 'Computer USB Port';
  const msg = $('#batt-message');
  msg.textContent = '';
  state.battStop = false;
  setBusy(true, '', { quiet: true });
  $('#batt-setup').classList.add('hidden');
  $('#batt-run').classList.remove('hidden');
  $('#btn-batt-next').classList.add('hidden');
  const phase = (seconds) => samplePhase(rx, { seconds, every: Math.min(CONFIG.batteryTest.everySeconds, Math.max(1, seconds / 4)), onSample: battShow, shouldStop: () => state.battStop });
  try {
    if (ble && !state.battBaseline) {
      if (state.link.sim) state.link.plug(false);
      battStep('Step 1 Of 2: On Battery', 'Keep the charger unplugged. Measuring what the unit uses on its own.');
      const s = await phase(battSeconds('baselineSeconds'));
      if (state.battStop) { msg.textContent = 'The test was stopped.'; return; }
      state.battBaseline = { summary: summarize(s), samples: s };
    }
    if (ble) {
      battStep('Step 2 Of 2: Plug In The Charger', `Unplug any other charger, plug the ${charger.toLowerCase()} into the unit, then press the button.`);
      $('#btn-batt-next').classList.remove('hidden');
      $('#btn-batt-next').focus();
      await new Promise((resolve) => { state.battPlug = resolve; });
      state.battPlug = null;
      $('#btn-batt-next').classList.add('hidden');
      if (state.battStop) { msg.textContent = 'The test was stopped.'; return; }
      if (state.link.sim) state.link.plug(true);
      battStep('Step 2 Of 2: Charging', 'Leave the charger plugged in. The reading settles after about a minute.');
    } else {
      battStep('Measuring On USB Power', 'Leave the cable plugged in. The reading settles after about a minute.');
    }
    const s = await phase(battSeconds('chargeSeconds'));
    if (state.battStop) { msg.textContent = 'The test was stopped before it finished, so there is no result.'; return; }
    const run = {
      charger, link: ble ? 'bluetooth' : 'usb', startedAt: new Date(s[0].t).toISOString(),
      baseline: state.battBaseline ? state.battBaseline.summary : null,
      plugged: summarize(s),
      samples: { baseline: state.battBaseline ? state.battBaseline.samples : [], plugged: s },
    };
    run.verdict = judge(run);
    state.batteryTests.push(run);
    if (state.snap) { state.snap.batteryTests = state.batteryTests; rerunChecks(); }
  } catch (e) {
    msg.textContent = `The battery test stopped: ${e.message}.`;
    if (e instanceof NoAnswerError) offerReconnect();
  } finally {
    state.battPlug = null;
    if (!ble && state.rx === rx) { try { await rx.exitMenu(); } catch { /* the unit went away */ } }
    $('#batt-run').classList.add('hidden');
    $('#batt-setup').classList.remove('hidden');
    setBusy(false);
    renderBattery();
  }
}

// ---------------------------------------------------------------------------
// Tilt test: does tilt compensation start, and if not, where does it stop?

function tiltSeconds(key) {
  const s = CONFIG.tiltTest[key];
  if (!state.link?.sim) return s;
  return { fixWaitSeconds: 20, maxSeconds: 30, holdSeconds: 5, fixEverySeconds: 6, minFixSeconds: 10 }[key];
}

// One quiet question to the unit, for the Tilt value in the top card (Bluetooth only).
async function pollTilt() {
  const rx = state.rx;
  state.tiltPollBusy = true;
  state.tiltPolledAt = Date.now();
  try {
    const r = await rx.get('tiltState');
    if (state.rx === rx && !state.busy && !r.error && r.value !== '' && !Number.isNaN(+r.value)) state.tiltNow = +r.value;
  } catch { /* the link went away; the lost-link handler deals with it */ } finally {
    state.tiltPollBusy = false;
  }
}

function renderTilt() {
  const show = !!state.snap && hasTilt(state.snap);
  $('#tilt-test').classList.toggle('hidden', !show);
  if (!show) return;
  const ble = isBle();
  $('#tilt-li-where').textContent = ble
    ? 'Take the unit outside on its pole, under open sky, and keep this phone or computer within a few steps so Bluetooth stays connected.'
    : 'Take the unit outside, under open sky, with the laptop plugged in by the USB cable. The cable keeps the unit off the pole, so hold it in your hands.';
  $('#tilt-li-corr').textContent = ble
    ? 'Get corrections to the unit from your base radio, or from the unit\'s own NTRIP client over WiFi. While this page is connected over Bluetooth, your survey app may not be able to connect to the unit.'
    : 'Get corrections to the unit the way you normally do. Your survey app can stay connected over Bluetooth while this page uses the cable.';
  $('#tilt-li-start').textContent = ble
    ? 'Press Start and hold the pole upright and still. The clock only starts once this page shows RTK FIX.'
    : 'Connecting the cable restarted the unit, so reconnect your survey app to it now. Wait until the app shows RTK FIX, then press Start. The clock only starts once this page shows RTK FIX too.';
  $('#tilt-li-rock').textContent = `Rock the ${ble ? 'pole' : 'unit'} back and forth ${ble ? '' : 'in your hands '}for five or six seconds at a steady pace, turn it a quarter turn, and rock again. The unit beeps once when the first step is done, and gives a longer beep when tilt is on.`;
  $('#tilt-cable-note').classList.toggle('hidden', ble);
  $('#btn-tilt-start').textContent = state.tiltTests.length ? 'Run The Tilt Test Again' : 'Start Tilt Test';
  // When the check itself shows why tilt cannot start, there is nothing to watch outdoors.
  const read = judgeReading(tiltReading(state.snap));
  const settled = !!read?.stops;
  $('#tilt-settled').classList.toggle('hidden', !settled);
  $('#tilt-settled').textContent = settled ? `There is no need to take this unit outside. The check already shows why tilt cannot start: ${read.title.replace(/^The /, 'the ')}.` : '';
  $('#tilt-setup').classList.toggle('hidden', settled);
  const box = $('#tilt-results');
  box.innerHTML = '';
  for (const run of [...state.tiltTests].reverse()) {
    const s = run.summary;
    const bits = [];
    if (s?.answered) {
      bits.push(`Watched for ${fmtSpan(s.seconds)}`);
      if (s.fixKnown) bits.push(`RTK FIX for ${fmtSpan(s.rtkFixSeconds)}`);
      if (s.firstRockedAt !== null) bits.push(`first step after ${fmtSpan(s.firstRockedAt)}`);
      if (s.firstOnAt !== null) bits.push(`tilt on after ${fmtSpan(s.firstOnAt)}`);
    }
    if (run.cut) bits.push(`the test ended early because ${run.cut}`);
    const card = findingCard({ level: run.verdict.level, title: run.verdict.title, detail: run.verdict.detail });
    const body = card.querySelector('div:last-child');
    if (bits.length) { const p = document.createElement('p'); p.className = 'fine'; p.textContent = `${bits.join(', ')}.`; body.appendChild(p); }
    body.insertAdjacentHTML('beforeend', tiltTimeline(run));
    box.appendChild(card);
  }
}

function tiltStep(title, text) {
  if ($('#tilt-step').textContent !== title) $('#tilt-step').textContent = title;
  if ($('#tilt-step-text').textContent !== text) $('#tilt-step-text').textContent = text;
}

function tiltShow(s, info, samples) {
  const thing = isBle() ? 'pole' : 'unit';
  if (s.tilt !== null) state.tiltNow = s.tilt;
  const rocked = samples.some((x) => x.tilt === 4 || x.tilt === 5);
  const on = samples.some((x) => x.tilt === 5);
  $('#tilt-t1').classList.toggle('done', !info.waiting);
  $('#tilt-t2').classList.toggle('done', rocked);
  $('#tilt-t3').classList.toggle('done', on);
  $('#tilt-now-fix').textContent = s.fix || 'Not Reported';
  $('#tilt-now-state').textContent = tiltWord(s.tilt);
  $('#tilt-now-time').textContent = info.waiting ? `Waiting ${fmtSpan(info.waited)}` : fmtSpan(info.since);
  const hold = tiltSeconds('holdSeconds');
  const fraction = info.waiting ? 0 : info.holdLeft !== null ? 1 - info.holdLeft / hold : Math.min(1, info.since / tiltSeconds('maxSeconds'));
  $('#tilt-bar').style.width = `${Math.round(fraction * 100)}%`;
  // No RTK FIX is the one thing the person has to act on, so that line stands out.
  $('#tilt-step-text').classList.toggle('tilt-warn', s.tilt !== 4 && s.tilt !== 5 && s.fix !== 'RTK FIX');
  if (s.tilt === 5) {
    tiltStep('Tilt Is On', `Keep moving the ${thing} the way you would while working. The page is checking that tilt stays on: ${Math.ceil(info.holdLeft)} s left.`);
  } else if (s.tilt === 4) {
    tiltStep('Step 3 Of 3: Keep Rocking', `The first step is done. Keep rocking the ${thing} until the longer beep.`);
  } else if (info.waiting) {
    const text = !s.fix ? 'The page cannot read the fix state yet. Hold the unit still under open sky.'
      : s.fix === 'RTK FLOAT' ? `The unit shows RTK FLOAT, not RTK FIX yet. Make sure corrections are still reaching it (${isBle() ? 'base radio on, or NTRIP connected on the unit' : 'survey app connected to the unit, NTRIP running'}), and hold it still.`
        : `No corrections are reaching the unit: it shows ${s.fix}. Start NTRIP in your survey app, or check the base radio.`;
    tiltStep('Step 1 Of 3: Getting RTK FIX', `${text} The clock has not started.`);
  } else if (s.fix && s.fix !== 'RTK FIX') {
    tiltStep('Step 2 Of 3: Waiting For RTK FIX To Return', `The unit shows ${s.fix}. Hold it still until RTK FIX comes back, then rock again.`);
  } else {
    tiltStep('Step 2 Of 3: Rock The ' + (thing === 'pole' ? 'Pole' : 'Unit'), `The unit has RTK FIX. Rock the ${thing} back and forth for five or six seconds, turn it a quarter turn, and rock again.`);
  }
}

async function runTiltTest() {
  if (!state.rx || state.busy) return;
  const ble = isBle();
  const rx = state.rx;
  const msg = $('#tilt-message');
  msg.textContent = '';
  state.tiltStop = false;
  setBusy(true, '', { quiet: true });
  // A phone that locks its screen drops the Bluetooth link, so keep the screen on.
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not available */ }
  $('#tilt-setup').classList.add('hidden');
  $('#tilt-run').classList.remove('hidden');
  $('#tilt-bar').style.width = '0%';
  for (const id of ['#tilt-t1', '#tilt-t2', '#tilt-t3']) $(id).classList.remove('done');
  for (const id of ['#tilt-now-fix', '#tilt-now-state', '#tilt-now-time']) $(id).textContent = '-';
  tiltStep('Reading The Tilt Sensor', 'Asking the unit for its tilt state.');
  const run = { link: ble ? 'bluetooth' : 'usb', startedAt: new Date().toISOString(), pre: null, summary: null, samples: [], stopped: false };
  const finish = () => {
    run.stopped = state.tiltStop || !!run.cut;
    if (run.samples.length) run.summary = summarizeTilt(run.samples);
    run.verdict = judgeTilt({ ...run, minFixSeconds: tiltSeconds('minFixSeconds') });
    state.tiltTests.push(run);
    state.tiltNow = run.summary?.answered ? run.summary.endTilt : run.pre.state;
    if (state.snap) { state.snap.tiltTests = state.tiltTests; rerunChecks(); }
  };
  try {
    if (state.link.sim) state.link.tiltStart();
    run.pre = await readTilt(rx, tiltReading(state.snap).base);
    const settled = run.pre.state === null || run.pre.base || judgeReading(run.pre)?.stops;
    if (!settled) {
      await watchTilt(rx, {
        ble, samples: run.samples,
        fixWaitSeconds: tiltSeconds('fixWaitSeconds'), maxSeconds: tiltSeconds('maxSeconds'), holdSeconds: tiltSeconds('holdSeconds'), fixEvery: tiltSeconds('fixEverySeconds'),
        onSample: tiltShow, shouldStop: () => state.tiltStop,
      });
    }
    finish();
  } catch (e) {
    // Keep what was seen before the link went away: it is still evidence.
    if (run.pre && run.samples.length >= 5) { run.cut = e instanceof NoAnswerError ? 'the unit stopped answering' : e.message; finish(); }
    else msg.textContent = `The tilt test stopped: ${e.message}.`;
    if (e instanceof NoAnswerError) offerReconnect();
  } finally {
    if (lock) { try { await lock.release(); } catch { /* already released */ } }
    if (!ble && state.rx === rx) { try { await rx.exitMenu(); } catch { /* the unit went away */ } }
    $('#tilt-run').classList.add('hidden');
    $('#tilt-setup').classList.remove('hidden');
    setBusy(false);
    renderTilt();
  }
}

// Changed Settings tab: what differs from how this model leaves the factory.
function renderChanged() {
  const tb = $('#changed-table tbody');
  const stb = $('#shipped-table tbody');
  tb.innerHTML = ''; stb.innerHTML = '';
  const tabBtn = $('#tabs button[data-tab=changed]');
  const label = '<span class="long">Changed </span>Settings';
  const intro = $('#changed-intro');
  const table = $('#changed-table');
  const shipped = $('#changed-shipped');
  if (!state.snap) {
    tabBtn.innerHTML = label;
    intro.textContent = 'Run a check to see which settings on this unit differ from its factory values.';
    table.classList.add('hidden'); shipped.classList.add('hidden');
    return;
  }
  const c = classifyChanged(state.snap);
  if (!c.supported) {
    tabBtn.innerHTML = label;
    intro.textContent = c.error === 'Not read'
      ? 'The list of changed settings was not read. Run the check again.'
      : 'This firmware cannot list its changed settings. Update the main firmware on the Firmware tab, then run the check again.';
    table.classList.add('hidden'); shipped.classList.add('hidden');
    return;
  }
  const n = c.changed.length;
  tabBtn.innerHTML = `${label}${n ? ` <span class="count">${n}</span>` : ''}`;
  const model = c.model || 'unit';
  const count = `${n} setting${n > 1 ? 's' : ''} on this unit differ${n > 1 ? '' : 's'}`;
  if (c.hasFactoryList) {
    intro.textContent = n
      ? `${count} from how a ${model} leaves the factory.`
      : `Nothing has been changed. Every setting is how a ${model} leaves the factory.`;
  } else {
    intro.textContent = n
      ? `${count} from the firmware's defaults for this receiver. This page has no confirmed factory list for the ${model} yet, so a few of these may be values the unit ships with.`
      : `Nothing differs from the firmware's defaults for this receiver.`;
  }
  table.classList.toggle('hidden', !n);
  for (const r of c.changed) {
    const tr = document.createElement('tr');
    const td = (text, lab) => { const e = document.createElement('td'); e.dataset.label = lab; e.textContent = text; return e; };
    const first = document.createElement('td');
    first.className = 'setting';
    const b = document.createElement('b'); b.textContent = r.label; first.appendChild(b);
    const code = document.createElement('code'); code.textContent = r.name; first.appendChild(code);
    if (r.why) { const w = document.createElement('small'); w.className = 'why'; w.textContent = r.why; first.appendChild(w); }
    tr.appendChild(first);
    tr.appendChild(td(r.value, 'This Unit'));
    tr.appendChild(td(r.def ?? '-', 'Factory'));
    tb.appendChild(tr);
  }
  shipped.classList.toggle('hidden', !c.shipped.length);
  $('#shipped-title').textContent = `Factory Values The Unit Also Lists (${c.shipped.length})`;
  for (const r of c.shipped) {
    const tr = document.createElement('tr');
    const first = document.createElement('td');
    first.className = 'setting';
    const b = document.createElement('b'); b.textContent = r.label; first.appendChild(b);
    const code = document.createElement('code'); code.textContent = r.name; first.appendChild(code);
    tr.appendChild(first);
    const v = document.createElement('td'); v.dataset.label = 'Value'; v.textContent = r.value; tr.appendChild(v);
    stb.appendChild(tr);
  }
}

function runAction(a) {
  if (a.kind === 'tab') showTab(a.args);
  else quickKey(a.kind);
}

function showTab(name) {
  state.tab = name;
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.panel').forEach((p) => p.classList.toggle('hidden', p.id !== `panel-${name}`));
  if (name === 'console') { const term = $('#term'); term.scrollTop = term.scrollHeight; $('#term-in').focus(); }
  if (name === 'report') refreshReport();
}

// ---------------------------------------------------------------------------
// In-page confirmation (replaces the browser's own dialogs)

let confirmResolve = null;
function askConfirm(text, { typed = null, yes = 'Yes' } = {}) {
  showTab('console');
  const strip = $('#confirm-strip');
  const input = $('#confirm-input');
  $('#confirm-text').textContent = text;
  $('#confirm-yes').textContent = yes;
  input.value = '';
  input.classList.toggle('hidden', !typed);
  if (typed) input.placeholder = `Type ${typed} to continue`;
  strip.classList.remove('hidden');
  strip.scrollIntoView({ block: 'nearest' });
  if (typed) input.focus(); else $('#confirm-yes').focus();
  return new Promise((resolve) => {
    confirmResolve = (v) => { strip.classList.add('hidden'); confirmResolve = null; resolve(v); };
  }).then((v) => (typed ? v && input.value.trim().toUpperCase() === typed : v));
}
function initConfirm() {
  $('#confirm-yes').addEventListener('click', () => confirmResolve && confirmResolve(true));
  $('#confirm-no').addEventListener('click', () => confirmResolve && confirmResolve(false));
  $('#confirm-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmResolve && confirmResolve(true); } });
}

// ---------------------------------------------------------------------------
// Console

function appendTerm(e) {
  const term = $('#term');
  const atBottom = term.scrollTop + term.clientHeight >= term.scrollHeight - 20;
  if (e.dir === 'tx') {
    const shown = e.text.replace(/\r/g, '⏎').replace(/\n/g, '⏎');
    const span = document.createElement('span');
    span.className = 'tx';
    span.textContent = `> ${shown}\n`;
    term.appendChild(span);
  } else if (e.dir === 'sys') {
    const span = document.createElement('span');
    span.className = 'sys';
    span.textContent = `${e.text}\n`;
    term.appendChild(span);
  } else {
    term.appendChild(document.createTextNode(e.text + '\n'));
  }
  while (term.childNodes.length > 4000) term.removeChild(term.firstChild);
  if (atBottom) term.scrollTop = term.scrollHeight;
}

function sysLine(text) { appendTerm({ dir: 'sys', text }); }

async function onTermSubmit(ev) {
  ev.preventDefault();
  const inp = $('#term-in');
  let text = inp.value.trim();
  inp.value = '';
  if (!state.rx) return;
  // A $SP sentence typed without its checksum gets one; the unit rejects it otherwise.
  if (/^\$SP[A-Z]+(,|$)/.test(text) && !text.includes('*')) text = spFrame(text.slice(1));
  try {
    await state.rx.send(text + '\r');
    if (!state.rx.inMenu) state.rx.inMenu = true;
    if (state.rx.inCli && (text === 'x' || text === 'exit')) state.rx.inCli = false;
    if (text === '+' && state.rx.inMenu) state.rx.inCli = true;
  } catch (e) { sysLine(`Could not send: ${e.message}`); }
}

async function guarded(label, fn) {
  if (!state.rx || state.busy) return;
  setBusy(true, label);
  try { await fn(); }
  catch (e) {
    sysLine(`${label} failed: ${e.message}`);
    if (e instanceof NoAnswerError) offerReconnect();
  }
  finally { setBusy(false); }
}

// The console went quiet (on a Torch: the LoRa radio took the port). Reopening the port restarts the unit.
function offerReconnect() {
  const d = $('#device-error');
  d.classList.remove('hidden');
  d.innerHTML = '<b>The unit stopped answering.</b> On a Torch this happens when the LoRa radio takes over the USB port. Reconnecting restarts the unit and brings the console back. ';
  const b = document.createElement('button');
  b.className = 'btn small';
  b.textContent = 'Reconnect';
  b.addEventListener('click', reconnect);
  d.appendChild(b);
}

async function reconnect() {
  const link = state.link;
  const port = state.port;
  if (!link || !port) return;
  $('#device-error').classList.add('hidden');
  stopLiveCard();
  try { await link.close(); } catch { /* ignore */ }
  await sleep(500);
  await link.open(port, CONFIG.consoleBaud);
  state.rx.inMenu = false; state.rx.inCli = false; state.rx.rebootSeen = false; state.rx.loraTimeoutOriginal = null;
  sysLine('Port reopened; the unit is restarting.');
  startLiveCard();
  await runCheck();
}

async function quickKey(key) {
  const rx = state.rx;
  if (!rx) return;
  switch (key) {
    case 'menu': return guarded('Opening the main menu', async () => { await rx.goMain(); showTab('console'); });
    case 'system': return guarded('Opening system status', () => enterSub('s', /^Menu: System/));
    case 'gnss': return guarded('Opening the GNSS menu', () => enterSub('1', /^Menu: GNSS Receiver/));
    case 'firmware': return guarded('Opening the firmware menu', () => enterSub('f', /^Menu: Firmware Update/));
    case 'back': return guarded('Going back', async () => {
      const lines = await rx._probe('x\r');
      if (lines.some((l) => /^Menu: Main/.test(l))) { rx.inMenu = true; rx.inCli = false; sysLine('Back at the main menu.'); }
      else if (lines.some((l) => /^Menu: /.test(l))) { rx.inMenu = true; }
      else if (lines.some((l) => /Exiting command mode/.test(l))) { rx.inCli = false; rx.inMenu = true; }
      else if (lines.some((l) => /,ERROR,/.test(l))) { sysLine('You are in command mode. Type exit, or use Main Menu.'); rx.inCli = true; }
      else { rx.inMenu = false; rx.inCli = false; rx.where = 'Closed'; sysLine('Menu closed. The unit is back to normal operation; use Main Menu to reopen it.'); }
    });
    case 'leave': return guarded('Closing the menu', async () => {
      await rx.goMain();
      await rx.send('x\r');
      rx.inMenu = false; rx.inCli = false; rx.where = 'Closed';
      await sleep(300);
      sysLine('Menu closed. The unit is back to normal operation.');
    });
    case 'rover': return guarded('Switching to rover mode', () => switchMode('R', 'ROVER'));
    case 'base': return guarded('Switching to base mode', () => switchMode('B', 'BASE'));
    case 'bt-on': return guarded('Turning Bluetooth on', async () => {
      if (!await askConfirm('Turn Bluetooth Low Energy on and restart the unit?')) return;
      await rx.set('bluetoothRadioType', 1);
      await rx.save();
      await rx.exe('REBOOT');
      sysLine('Bluetooth set to Low Energy. The unit is restarting.');
      await afterRestart();
    });
    case 'reboot': return guarded('Restarting the unit', async () => {
      if (!await askConfirm('Restart the unit now? It loses its current fix and comes back in a few seconds.', { yes: 'Restart' })) return;
      await rx.exe('REBOOT');
      sysLine('Restart requested.');
      await afterRestart();
    });
    case 'factory': return guarded('Factory reset', async () => {
      const ok = await askConfirm('This erases every setting on the unit (WiFi, NTRIP, profiles) and restarts it.', { typed: 'RESET', yes: 'Erase Everything' });
      if (!ok) { sysLine('Factory reset cancelled.'); return; }
      await rx.exe('FACTORYRESET');
      sysLine('Factory reset requested. The unit erases its settings and restarts.');
      await afterRestart();
    }).then(() => { if (state.rx && !state.busy) { showTab('check'); return runCheck(); } return undefined; });
    default: return undefined;
  }
}

async function enterSub(key, titleRe) {
  await state.rx.goSub(key, titleRe);
  showTab('console');
}

// The System menu's R/B keys change the mode at once; on some firmware the menus then
// close by themselves, so do not insist on a menu print afterwards. Confirm by reading lastState.
async function switchMode(letter, word) {
  const rx = state.rx;
  await rx.goSub('s', /^Menu: System/);
  await rx.send(letter + '\r');
  await sleep(2500);
  for (let i = 0; i < 2; i++) {
    const at = rx.log.length;
    await rx.send('x\r');
    try { await rx.expect(/^x\) Exit/, 1500, at); } catch { break; }
  }
  rx.inMenu = false;
  await sleep(1500);
  const STATES = { 0: 'ROVER', 1: 'BASE', 2: 'NTP', 3: 'BASE CASTER', 4: 'BASE ASSIST' };
  let now = null;
  try {
    const r = await rx.get('lastState');
    if (!r.error) now = STATES[+r.value] || null;
    await rx.exitCli();
    await rx.exitMenu();
  } catch { /* leave it */ }
  if (now && now !== word) {
    sysLine(`The unit reports ${now} mode, not ${word}. Check the Console output above.`);
    $('#dev-mode').textContent = now;
  } else {
    sysLine(`Switched to ${word}. Give the unit a few seconds to reconfigure.`);
    $('#dev-mode').textContent = word;
  }
}

async function afterRestart() {
  setStage('Waiting for the unit to come back');
  if (isBle()) {
    // The Bluetooth link drops while the unit restarts; connect to the same unit again.
    const link = state.link;
    const device = state.port;
    state.expectingRestart = true;
    // The unit answers first and restarts a little later; a factory reset erases its settings
    // before it does (measured on an FPM-T: more than ten seconds). Wait for the link to
    // really drop, then give the unit time to start, then connect to it again.
    const dropBy = Date.now() + (state.sim ? 3000 : 45000);
    while (link.connected && Date.now() < dropBy) await sleep(250);
    const dropped = !link.connected;
    let ok = !dropped;
    if (dropped) {
      await sleep(state.sim ? 1500 : 8000);
      for (let i = 0; i < 8 && !ok && state.link === link; i++) {
        try { await link.open(device); ok = true; } catch { await sleep(4000); }
      }
    }
    state.expectingRestart = false;
    if (!dropped) sysLine('The unit kept its Bluetooth link, so it may not have restarted.');
    else if (ok) sysLine('Reconnected over Bluetooth.');
    else onLinkLost('The unit did not come back over Bluetooth. Press Connect Over Bluetooth again once it has started.');
    return;
  }
  await sleep(6000);
  if (state.rx) { state.rx.inMenu = false; state.rx.inCli = false; }
}

async function onSettingSubmit(ev) {
  ev.preventDefault();
  const name = $('#setting-name').value.trim();
  const value = $('#setting-value').value.trim();
  const out = $('#setting-out');
  if (!name) return;
  await guarded(value ? `Writing ${name}` : `Reading ${name}`, async () => {
    const rx = state.rx;
    if (value) {
      if (!await askConfirm(`Set ${name} to "${value}" on the unit?`, { yes: 'Set It' })) return;
      await rx.set(name, value);
      await rx.save();
      out.textContent = `${name} = ${value} (saved)`;
    } else {
      const r = await rx.get(name);
      out.textContent = r.error ? `${name}: ${r.error}` : `${name} = ${r.value}`;
    }
    await rx.exitCli();
  });
}

// ---------------------------------------------------------------------------
// Report

function reportInputs() {
  return {
    snap: state.snap, findings: state.findings, log: state.rx?.log || [],
    problem: $('#problem').value, contact: $('#contact').value, fw: state.fw,
  };
}

function refreshReport() {
  if (state.tab !== 'report' && !state.snap) return;
  $('#report-preview').value = buildReport(reportInputs());
}

async function onDownload() {
  const name = reportFileName(state.snap, 'html');
  const html = await buildReportHtml(reportInputs());
  downloadFile(name, html, 'text/html;charset=utf-8');
  $('#report-help').textContent = `Saved as ${name} in your downloads. It opens in any browser and prints to PDF.`;
}

function onEmail() {
  const fileName = reportFileName(state.snap, 'html');
  const sum = emailSummary({ snap: state.snap, findings: state.findings, problem: $('#problem').value, fileName });
  location.href = mailtoUrl(sum);
}

async function onCopy() {
  try {
    await navigator.clipboard.writeText(buildReport(reportInputs()));
    $('#report-help').textContent = 'The report text is on the clipboard. Paste it into a forum post or an email.';
  } catch (e) {
    $('#report-help').textContent = `Could not copy: ${e.message}`;
  }
}

// ---------------------------------------------------------------------------
// Firmware

function renderManualLinks() {
  const d = CONFIG.docs;
  const items = [
    ['Main firmware with the SparkFun uploader (Windows, macOS, Linux)', d.esp32Update],
    ['LG290P receiver (TX2, Postcard) with QGNSS', d.lg290pUpdate],
    ['UM980 receiver (Torch) with UPrecise', d.um980Update],
    ['u-blox receivers (FPX, EVK)', d.ubloxUpdate],
    ['mosaic-X5 receiver (FPM, Facet X5)', d.mosaicUpdate],
    ['LoRa radio (Torch) with STM32CubeProgrammer', d.loraUpdate],
  ];
  $('#manual-links').innerHTML = items.map(([t, u]) => `<li><a href="${u}" target="_blank" rel="noopener">${t}</a></li>`).join('');
}

function renderVersions() {
  const tb = $('#versions tbody');
  tb.innerHTML = '';
  const src = $('#fw-source');
  if (state.fwError) src.textContent = `The firmware list could not be loaded (${state.fwError.message}). Updates are unavailable until it loads.`;
  else if (state.fw) src.textContent = `Firmware list from ${state.fw.url.replace(/^https:\/\/raw\.githubusercontent\.com\//, '')} (checked ${state.fw.loadedAt.toLocaleString()}).`;
  const rows = state.snap ? installedVersions(state.snap) : [];
  renderWifiIntro(isBle(), rows);
  const rel = state.fw ? latestMain(state.fw.rows, { rc: false }) : null;
  const beta = state.fw ? latestMain(state.fw.rows, { rc: true }) : null;
  $('#fw-release-label').textContent = rel ? `${rowVersion(rel)} (${(rel.bytes / 1048576).toFixed(1)} MB)` : '(list not loaded)';
  $('#fw-beta-label').textContent = beta ? `${rowVersion(beta)} (${(beta.bytes / 1048576).toFixed(1)} MB)` : '(none)';
  $$('input[name=fw-pick]')[1].disabled = !beta;

  if (!rows.length) {
    tb.innerHTML = '<tr><td colspan="4" class="muted">Connect a unit to see its versions.</td></tr>';
  }
  let banner = null;
  for (const v of rows) {
    const tr = document.createElement('tr');
    let latest = '-'; let status = ''; let cls = 'status-info';
    if (v.subsystem === 'Main') {
      const inst = mainVersionOf(state.snap);
      if (rel) {
        latest = rowVersion(rel);
        const ble = isBle();
        if (inst?.dev) { status = 'Developer build: update over USB'; cls = 'status-old'; banner = banner || `This unit runs a developer build (${inst.raw}). The current release is ${rowVersion(rel)}; ${ble ? 'a developer build only updates over the USB cable, which takes about four minutes.' : 'writing it over USB takes about four minutes.'}`; }
        else if (inst && compareMain(inst, rel) < 0) { status = ble ? 'Update available over WiFi or USB' : 'Update available below'; cls = 'status-old'; banner = banner || `Main firmware ${rowVersion(rel)} is available (this unit has ${inst.raw}). ${ble ? 'The unit can install it itself over WiFi below, or connect the USB cable.' : 'Updating over USB takes about four minutes.'}`; }
        else if (inst) { status = 'Current'; cls = 'status-ok'; }
      }
    } else if (state.fw) {
      const row = latestFor(state.fw.rows, v.chip);
      if (row) {
        latest = rowVersion(row);
        const c = compareSubsystem(v.version, row);
        if (c === null) status = v.version ? 'Could not compare' : 'Installed version not read';
        else if (c < 0) { status = 'Update available over WiFi'; cls = 'status-old'; }
        else { status = 'Current'; cls = 'status-ok'; }
      }
    }
    tr.innerHTML = '<td></td><td></td><td></td><td class=""></td>';
    const cells = tr.children;
    cells[0].textContent = `${v.subsystem} (${v.chip})`; cells[0].dataset.label = 'Part';
    cells[1].textContent = v.version || '(unknown)'; cells[1].dataset.label = 'Installed';
    cells[2].textContent = latest; cells[2].dataset.label = 'Latest release';
    cells[3].textContent = status; cells[3].dataset.label = 'Status'; cells[3].className = cls;
    tb.appendChild(tr);
  }
  $('#fw-banner').classList.toggle('hidden', !banner || !state.rx);
  if (banner) $('#fw-banner-text').textContent = banner;
  updateFlashButton();
  renderWifiBoxes();
}

function updateFlashButton() {
  const pick = $('input[name=fw-pick]:checked')?.value;
  const row = state.fw ? latestMain(state.fw.rows, { rc: pick === 'beta' }) : null;
  $('#btn-flash').disabled = state.busy || !row || !state.rx || isBle();
}

function flashLog(text, partial = false) {
  const el = $('#flash-log');
  el.classList.remove('hidden');
  if (partial) el.textContent += text; else el.textContent += text + '\n';
  el.scrollTop = el.scrollHeight;
}

async function onFlash() {
  if (!state.rx || state.busy || !state.fw) return;
  const pick = $('input[name=fw-pick]:checked')?.value;
  const row = latestMain(state.fw.rows, { rc: pick === 'beta' });
  if (!row) return;
  const inst = mainVersionOf(state.snap);
  showTab('update');

  setBusy(true, 'Updating the main firmware');
  $('#flash-log').textContent = '';
  flashLog(`Writing main firmware ${rowVersion(row)}${inst ? ` over ${inst.raw}` : ''}. Keep the cable in until this says it is finished.`);
  const bar = $('#flash-bar');
  $('#flash-progress').classList.remove('hidden');
  bar.style.width = '0%';
  const d = $('#device-error');
  d.classList.add('hidden');
  try {
    flashLog(`Downloading ${row.file_name}`);
    const app = await downloadBinary(fileUrl(row), (got, total) => { bar.style.width = `${total ? Math.round((got / total) * 20) : 5}%`; });
    if (row.bytes && app.length !== row.bytes) throw new Error(`Downloaded ${app.length} bytes, expected ${row.bytes}`);
    if (row.crc32 !== null) {
      const c = crc32(app);
      if (c !== row.crc32) throw new Error(`Checksum mismatch (got ${c.toString(16)}, expected ${row.crc32.toString(16)})`);
      flashLog(`Checksum verified (${app.length} bytes).`);
    }
    flashLog('Downloading the boot record');
    const bootApp0 = await downloadBinary(CONFIG.bootApp0Url);
    flashLog('Loading the flashing tool');
    await loadEsptool();
    bar.style.width = '22%';

    if (state.link.kind === 'sim') {
      flashLog('Simulated unit: pretending to write.');
      for (let i = 22; i <= 100; i += 6) { await sleep(150); bar.style.width = `${i}%`; }
      flashLog('Done (simulation). Checking the unit again.');
      setBusy(false);
      await runCheck();
      flashLog(nowInstalled());
      return;
    }

    flashLog('Closing the console and entering the bootloader');
    try { await state.rx.restoreLoraTimeout(); await state.rx.exitMenu(); } catch { /* ignore */ }
    const link = state.link;
    const port = state.port;
    stopLiveCard();
    await link.close();
    try {
      await flashMain({
        port, app, bootApp0, baud: 115200,
        log: flashLog,
        progress: (idx, written, total, count) => {
          const base = 22 + (78 * idx) / count;
          bar.style.width = `${Math.round(base + (78 / count) * (written / total))}%`;
        },
      });
    } finally {
      flashLog('Reopening the console');
      await sleep(1500);
      await link.open(port, CONFIG.consoleBaud);
      state.rx.inMenu = false; state.rx.inCli = false; state.rx.rebootSeen = false;
      startLiveCard();
    }
    bar.style.width = '100%';
    flashLog('Update finished. Waiting for the unit to start, then checking it again.');
    await sleep(8000);
    setBusy(false);
    await runCheck();
    flashLog(nowInstalled());
    showTab('check');
  } catch (e) {
    flashLog(`Update failed: ${e.message}`);
    d.classList.remove('hidden');
    d.innerHTML = `<b>The update did not complete.</b> ${e.message}. The unit normally still starts with its old firmware. If it does not, the <a href="${CONFIG.docs.esp32Update}" target="_blank" rel="noopener">SparkFun uploader</a> can rewrite it fully.`;
  } finally {
    setBusy(false);
  }
}

// The WiFi update shows a short status, one row per part and a bar. Everything the unit
// prints goes to a folded log underneath: on an FPX-T one update is about 400 lines.
const PART_NAMES = { IMU: 'Tilt sensor', LORA: 'LoRa radio', GNSS: 'Receiver', ESP32: 'Main firmware', SOC: 'Main firmware' };
let wifiParts = new Map();

function wifiRaw(text) {
  const el = $('#wifi-log');
  $('#wifi-details').classList.remove('hidden');
  el.textContent += text + '\n';
  el.scrollTop = el.scrollHeight;
}

// A message from this page. kind 'ok' or 'bad' marks the final result.
function wifiLog(text, kind = null) {
  $('#wifi-panel').classList.remove('hidden');
  const st = $('#wifi-status');
  st.className = kind === 'ok' ? 'notice ok' : kind === 'bad' ? 'notice error' : 'update-status';
  st.textContent = text;
  if (kind) $('#wifi-progress').classList.add('hidden');
  wifiRaw(text);
}

function wifiReset() {
  wifiParts = new Map();
  $('#wifi-log').textContent = '';
  $('#wifi-parts').innerHTML = '';
  $('#wifi-progress').classList.add('hidden');
  $('#wifi-bar').style.width = '0%';
}

function wifiPart(sub, chip, change) {
  const key = sub.toUpperCase();
  let p = wifiParts.get(key);
  if (!p) {
    const li = document.createElement('li');
    li.innerHTML = '<span><b></b> <span class="ver"></span></span><span class="state"></span>';
    $('#wifi-parts').appendChild(li);
    p = { li, name: PART_NAMES[key] || sub, pct: 0 };
    li.querySelector('b').textContent = `${p.name} (${chip})`;
    wifiParts.set(key, p);
  }
  if (change.from) p.li.querySelector('.ver').textContent = `${change.from} to ${change.to}`;
  if (change.pct !== undefined) p.pct = change.pct;
  if (change.done) { p.li.className = 'done'; p.li.querySelector('.state').textContent = 'Done'; return; }
  if (change.failed) { p.li.className = 'failed'; p.li.querySelector('.state').textContent = 'Failed'; return; }
  p.li.querySelector('.state').textContent = `${p.pct}%`;
  $('#wifi-progress').classList.remove('hidden');
  $('#wifi-bar').style.width = `${p.pct}%`;
  const st = $('#wifi-status');
  st.className = 'update-status';
  st.textContent = `Writing the ${p.name.toLowerCase()} firmware. Keep the unit on and connected.`;
}

// A line the unit printed: always kept in the folded log, shown above only when it says
// something a person needs.
function wifiUnit(l) {
  wifiRaw(l);
  const say = (t) => { const st = $('#wifi-status'); st.className = 'update-status'; st.textContent = t; };
  let m;
  if (/^Scanning for WiFi/.test(l)) say('The unit is looking for the WiFi network.');
  else if ((m = /^WiFi: Station online \(([^:]+): (?!0\.0\.0\.0)/.exec(l))) say(`The unit is on WiFi (${m[1]}) and is checking for newer firmware.`);
  else if ((m = /^(\w+) \(([^)]+)\) updating from v?(\S+) to v?(\S+)/.exec(l))) wifiPart(m[1], m[2], { from: m[3], to: m[4] });
  else if ((m = /^(\w+) \(([^)]+)\) Update Progress: \[[#-]*\] (\d+)%/.exec(l))) wifiPart(m[1], m[2], { pct: +m[3] });
  else if ((m = /^(\w+) \(([^)]+)\) firmware update completed successfully/.exec(l))) wifiPart(m[1], m[2], { done: true });
  else if ((m = /^(\w+) \(([^)]+)\) firmware update failed!/.exec(l))) wifiPart(m[1], m[2], { failed: true });
  else if (/^Rebooting/.test(l)) { say('Every part is written. The unit is restarting.'); $('#wifi-progress').classList.add('hidden'); }
}

// Last line of an update: what the check that just ran found installed.
function wifiDone() {
  const t = nowInstalled();
  const read = /^Installed now/.test(t);
  wifiLog(read ? `Update finished. ${t}` : t, read ? 'ok' : 'bad');
}

// ---- WiFi for the update -----------------------------------------------------
// The boxes always show what the unit will use. A typed password is never cleared, an empty
// password box never overwrites the one on the unit, and whatever is written is read back
// from the unit before the update starts.

const savedWifi = () => (state.snap?.cli?.wifiNetwork_0SSID?.value || '').trim();

function renderWifiBoxes() {
  const name = $('#wifi-ssid'); const pass = $('#wifi-pass'); const note = $('#wifi-saved-note');
  const saved = savedWifi();
  if (!name.dataset.touched) name.value = saved;
  pass.placeholder = saved ? 'WiFi password (leave empty to keep the one saved on the unit)' : 'WiFi password';
  note.textContent = !state.snap ? ''
    : saved ? `This unit has the network ${saved} saved. Leave the password box empty to use it as it is, or type the password to replace the one on the unit.`
      : 'This unit has no WiFi network saved yet. Type the name and password of a 2.4 GHz network with internet.';
}

// Commas, quotes and backslashes split or end a value; the firmware takes such a value in quotes.
const spValue = (v) => (/[,"\\]|^\s|\s$/.test(v) ? `"${v.replace(/([\\"])/g, '\\$1')}"` : v);

// Writes only what changed and proves it: the unit is asked for the name and password again
// and both must match what was typed. Returns the network the unit will use.
async function saveWifi(rx) {
  const saved = savedWifi();
  const ssid = $('#wifi-ssid').value.trim() || saved;
  const pass = $('#wifi-pass').value.trim();
  const nameChanged = ssid !== saved;
  if (!nameChanged && !pass) return ssid; // nothing typed: the unit keeps what it has
  wifiLog(`Saving the WiFi network ${ssid} on the unit.`);
  if (nameChanged) await rx.set('wifiNetwork_0SSID', spValue(ssid));
  // A new network replaces the old password even when the new one has none (an open network).
  if (pass || nameChanged) await rx.set('wifiNetwork_0Password', spValue(pass));
  await rx.save();
  const backName = await rx.get('wifiNetwork_0SSID');
  const backPass = pass || nameChanged ? await rx.get('wifiNetwork_0Password') : null;
  if (backName.value !== ssid) throw new Error(`the unit did not keep the network name (it holds "${backName.value ?? backName.error}")`);
  if (backPass && backPass.value !== pass) throw new Error(`the unit did not keep the password as typed (it holds ${(backPass.value || '').length} characters, ${pass.length} were typed)`);
  if (state.snap?.cli) state.snap.cli.wifiNetwork_0SSID = { value: ssid };
  delete $('#wifi-ssid').dataset.touched;
  renderWifiBoxes();
  wifiLog(pass ? `Saved and read back from the unit: network ${ssid}, password ${pass.length} characters, exactly as typed.`
    : `Saved and read back from the unit: network ${ssid}, no password.`);
  return ssid;
}

// A unit gives up on WiFi after its own wait time, 10 seconds on the two units measured, and an
// office network can take longer than that to hand out an address. The wait is not a $SP
// setting; it sits in System > Debug Software. Returns the old value, or null when unchanged.
async function setWifiWait(rx, ms) {
  try {
    await rx.goSub('s', /^Menu: System/);
    const lines = await rx._probe('d\r', 3000);
    const m = lines.map((l) => /^(\d+)\) WiFi Connect Timeout \(ms\): (\d+)/.exec(l)).find(Boolean);
    if (!m || +m[2] === ms) return null;
    await rx._probe(`${m[1]}\r`, 1500);
    const after = await rx._probe(`${ms}\r`, 3000);
    return after.some((l) => new RegExp(`WiFi Connect Timeout \\(ms\\): ${ms}`).test(l)) ? +m[2] : null;
  } catch { return null; } finally {
    try { await rx.goMain(); } catch { /* the next step opens the menu again */ }
  }
}

// One request to the unit. It starts only once its menus are closed, lists every part before
// it writes anything (a part that needs nothing reads "firmware is current" in that list),
// restarts when it wrote something and says "not rebooting" otherwise.
async function wifiAttempt(rx) {
  await rx.goSub('f', /^Menu: Firmware Update/);
  const from = rx.log.length;
  await rx.send('P\r');
  await sleep(700);
  await rx.send('x\r');
  await sleep(700);
  await rx.send('x\r');
  rx.inMenu = false; rx.inCli = false; rx.rebootSeen = false;
  const t0 = Date.now();
  let lastShown = from; let lastLineAt = Date.now();
  let outcome = null; let wrote = false; let partFailed = false;
  while (Date.now() - t0 < 20 * 60 * 1000) {
    await sleep(1000);
    if (!state.rx) return { outcome: 'lost', wrote };
    const lines = rx.linesSince(lastShown);
    lastShown = rx.log.length;
    if (lines.length) lastLineAt = Date.now();
    let ended = false; let noStart = false;
    for (const l of lines) {
      wifiUnit(l);
      if (/update completed successfully|updated successfully/i.test(l)) wrote = true;
      if (/firmware update failed!/i.test(l)) partFailed = true;
      if (/not rebooting|All subsystems up to date|No new firmware available/i.test(l)) ended = true;
      if (/No Internet|failed to connect to the network|Failed to get version number|Network not available|server not available|OTA failed/i.test(l)) noStart = true;
    }
    if (rx.rebootSeen) { outcome = 'done'; break; }
    if (noStart && !wrote) { outcome = 'offline'; break; }
    if (ended) { outcome = partFailed ? 'failed' : wrote ? 'done' : 'current'; break; }
    // A part was written or failed and the unit has printed nothing more for two minutes.
    if ((wrote || partFailed) && Date.now() - lastLineAt > 120000) { outcome = partFailed ? 'failed' : 'done'; break; }
  }
  return { outcome, wrote, restarted: !!state.rx && rx.rebootSeen };
}

async function onWifiUpdate() {
  const rx = state.rx;
  if (!rx || state.busy) return;
  showTab('update');
  wifiReset();
  if (!$('#wifi-ssid').value.trim() && !savedWifi()) {
    wifiLog('Type the WiFi network name first. The unit has no network saved, so it has nothing to join.', 'bad');
    $('#wifi-ssid').focus();
    return;
  }
  setBusy(true, 'Asking the unit to update over WiFi');
  try {
    const ssid = await saveWifi(rx);
    if (isBle()) { await wifiUpdateOverBle(rx); return; }
    await rx.goSub('f', /^Menu: Firmware Update/);
    if (!rx.linesSince(Math.max(0, rx.log.length - 40)).some((l) => /^P\) Update to latest product/.test(l))) {
      wifiLog('This unit\'s main firmware is too old to fetch its own updates. Update the main firmware first with the button above, then press Update Over WiFi again.', 'bad');
      try { await rx.goMain(); await rx.exitMenu(); } catch { /* ignore */ }
      return;
    }
    const waitWas = await setWifiWait(rx, 120000);
    let r = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      wifiLog(attempt === 1 ? `Update requested. The unit joins ${ssid}, then downloads and writes each newer part. This can take 10 minutes or more.`
        : `The unit could not get on ${ssid} yet. Trying again, attempt ${attempt} of 3.`);
      r = await wifiAttempt(rx);
      if (r.outcome !== 'offline') break;
    }
    if (r.outcome === 'lost' || !state.rx) { wifiLog('The connection was lost while waiting.', 'bad'); return; }
    if (r.restarted) { wifiLog('The unit restarted after the update.'); await sleep(6000); }
    state.rx.inMenu = false; state.rx.inCli = false;
    if (waitWas !== null) { await setWifiWait(rx, waitWas); try { await rx.exitMenu(); } catch { /* ignore */ } }
    const problem = r.outcome === 'offline' ? `The unit could not get on ${ssid} after three tries, so nothing was updated. The name and password were saved and read back from the unit, so check that they are right, and that it is a 2.4 GHz network with internet. Then press Update Over WiFi again.`
      : r.outcome === 'failed' ? 'One part did not finish updating. Press Update Over WiFi to try it again.'
        : r.outcome === null ? 'No clear outcome was seen in 20 minutes. The Console tab shows everything the unit printed.' : null;
    if (r.outcome === 'current') { wifiLog('Nothing newer was found for this unit.', 'ok'); return; }
    if (r.outcome === 'offline') { wifiLog(problem, 'bad'); return; }
    // Something may have been written: read the unit again so the table and the unit card
    // show what is installed now.
    wifiLog('Checking the unit again.');
    setBusy(false);
    await runCheck();
    if (problem) wifiLog(`${problem} ${nowInstalled()}`, 'bad'); else wifiDone();
  } catch (e) {
    wifiLog(`Could not start the update: ${e.message}.`, 'bad');
  } finally {
    setBusy(false);
  }
}

// Over Bluetooth the unit's own update is started with a command. The unit answers OK when it
// starts, reports main firmware progress as ESPUPDATEPROGRESS lines, and drops the link when it
// restarts. A receiver-only update prints nothing here: its NMEA stream pauses while the chip is
// written and resumes afterwards, which is what this watches for.
async function wifiUpdateOverBle(rx) {
  wifiLog('Asking the unit to check for newer firmware over WiFi');
  const from = rx.log.length;
  let started = false;
  try {
    await rx.exe('UPDATEFIRMWARE', 90000);
    started = true;
  } catch (e) {
    if (/No Internet/i.test(e.message)) { wifiLog('The unit reports no internet: it could not join a WiFi network. Check the network name and password, and that it is a 2.4 GHz network.'); return; }
    if (/No answer|NoAnswer/i.test(e.message) || e instanceof NoAnswerError) { wifiLog('No answer in 90 seconds. The unit may be busy joining WiFi; watch its display or try again in a minute.'); return; }
    wifiLog(`The unit answered: ${e.message}`);
    return;
  }
  if (!started) return;
  wifiLog('Update started. The unit downloads and writes each newer part; the Bluetooth link drops when it restarts. This can take 10 minutes or more.');
  const link = state.link;
  const device = state.port;
  state.expectingRestart = true;
  const t0 = Date.now();
  let lastShown = from;
  let outcome = null;
  let lastNmea = link.nmeaLines || 0;
  let lastNmeaAt = Date.now();
  let paused = false;
  while (Date.now() - t0 < 15 * 60 * 1000) {
    await sleep(1000);
    if (state.link !== link) { outcome = 'lost'; break; }
    for (const l of rx.linesSince(lastShown)) {
      const m = /ESPUPDATEPROGRESS,"?(\d+)"?/.exec(l);
      if (m) wifiPart('ESP32', 'ESP32', { pct: +m[1] });
      else if (/ERROR/i.test(l)) { wifiUnit(l); outcome = outcome || 'failed'; }
      else if (/CURRENT|No new firmware|up to date/i.test(l)) { wifiUnit(l); outcome = outcome || 'current'; }
      else wifiUnit(l);
    }
    lastShown = rx.log.length;
    if (!link.connected) { outcome = 'restarted'; break; }
    const n = link.nmeaLines || 0;
    if (n !== lastNmea) {
      if (paused) { outcome = 'done'; break; }
      lastNmea = n; lastNmeaAt = Date.now();
    } else if (!paused && Date.now() - lastNmeaAt > 20000) {
      paused = true;
      wifiLog('The position stream paused: the unit is writing a chip.');
    }
    if (outcome === 'failed' || outcome === 'current') break;
  }
  if (outcome === 'restarted') {
    wifiLog('The unit restarted. Reconnecting over Bluetooth.');
    await sleep(state.sim ? 1500 : 12000);
    let ok = false;
    for (let i = 0; i < 5 && !ok && state.link === link; i++) {
      try { await link.open(device); ok = true; } catch { await sleep(5000); }
    }
    state.expectingRestart = false;
    if (ok) { wifiLog('Reconnected. Checking the unit again.'); setBusy(false); await runCheck(); wifiDone(); }
    else onLinkLost('The unit did not come back over Bluetooth. Press Connect Over Bluetooth again once it has started.');
    return;
  }
  state.expectingRestart = false;
  if (outcome === 'done') { wifiLog('The receiver update finished. Checking the unit again.'); setBusy(false); await runCheck(); wifiDone(); }
  else if (outcome === 'failed') wifiLog('The unit could not complete the update. The most common cause is no internet on the WiFi network, or a 5 GHz only network; the unit needs 2.4 GHz.', 'bad');
  else if (outcome === 'current') wifiLog('Nothing newer was found for this unit.', 'ok');
  else if (outcome === 'lost') wifiLog('The connection was lost while waiting.', 'bad');
  else { wifiLog('No clear outcome was seen in 15 minutes. Checking the unit again.'); setBusy(false); await runCheck(); wifiDone(); }
}

// One line for the update logs: what the check that just ran read from the unit.
function nowInstalled() {
  const rows = state.snap ? installedVersions(state.snap) : [];
  if (!rows.length) return 'The versions could not be read after the update. Press Run Check Again.';
  return `Installed now: ${rows.map((v) => `${v.subsystem} ${v.version || 'not read'}`).join(', ')}.`;
}

init();
