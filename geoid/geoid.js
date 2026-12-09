// Set Geoid: sets the geoid value inside a SparkPNT receiver with a Septentrio mosaic chip
// (FPM, FPM-T, SXM-E) over the USB cable, using the chip's own USB serial port.
// No build step. Chrome or Edge on a computer (Web Serial).

const SEPTENTRIO_USB_VENDOR = 0x152a;
const TILE_FOLDER = 'tiles/';

// ---------------------------------------------------------------- GEOID18 lookup

function tileName(lat, lon) {
  const la = Math.floor(lat), lo = Math.floor(lon);
  const p2 = (n) => String(Math.abs(n)).padStart(2, '0');
  const p3 = (n) => String(Math.abs(n)).padStart(3, '0');
  return `g18_${la >= 0 ? 'N' : 'S'}${p2(la)}${lo < 0 ? 'W' : 'E'}${p3(lo)}.gt`;
}

// One 1 x 1 degree tile: 16-byte header, then n x n int16 counts, south to north, west to east.
export function geoidFromTile(buffer, lat, lon) {
  const v = new DataView(buffer);
  const magic = String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3));
  if (magic !== 'GEOT' || v.getUint16(4, true) !== 1) throw new Error('The geoid file is damaged.');
  const lat0 = v.getInt16(8, true), lon0 = v.getInt16(10, true);
  const n = v.getUint16(12, true), unit = v.getUint16(14, true);
  const fr = (lat - lat0) * (n - 1), fc = (lon - lon0) * (n - 1);
  const r = Math.min(Math.floor(fr), n - 2), c = Math.min(Math.floor(fc), n - 2);
  const dr = fr - r, dc = fc - c;
  const val = (rr, cc) => {
    const count = v.getInt16(16 + 2 * (rr * n + cc), true);
    if (count === -32768) throw new Error('GEOID18 has no value at this spot.');
    return count * unit / 1e6;
  };
  return (1 - dr) * (1 - dc) * val(r, c) + (1 - dr) * dc * val(r, c + 1)
    + dr * (1 - dc) * val(r + 1, c) + dr * dc * val(r + 1, c + 1);
}

export async function geoid18(lat, lon) {
  const res = await fetch(TILE_FOLDER + tileName(lat, lon));
  if (!res.ok) throw new Error('GEOID18 does not cover this location. It covers the lower 48 states.');
  return geoidFromTile(await res.arrayBuffer(), lat, lon);
}

// ---------------------------------------------------------------- Septentrio command link

class SerialTransport {
  constructor(port) { this.port = port; this.onText = () => {}; this.onLost = () => {}; }

  async open() {
    await this.port.open({ baudRate: 115200, bufferSize: 65536 });
    this.writer = this.port.writable.getWriter();
    this.open_ = true;
    this._loop();
  }

  async _loop() {
    const dec = new TextDecoder('utf-8', { fatal: false });
    while (this.open_ && this.port.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) this.onText(dec.decode(value, { stream: true }));
        }
      } catch (e) {
        if (!this.port.readable) { this.open_ = false; this.onLost(e); }
      } finally {
        try { this.reader.releaseLock(); } catch { /* already released */ }
      }
    }
  }

  async write(text) { await this.writer.write(new TextEncoder().encode(text)); }

  async close() {
    this.open_ = false;
    try { await this.reader.cancel(); } catch { /* ignore */ }
    try { this.writer.releaseLock(); } catch { /* ignore */ }
    try { await this.port.close(); } catch { /* ignore */ }
  }
}

// A pretend receiver for trying the page without hardware: add ?sim=1 (or ?sim=login) to the address.
class SimTransport {
  constructor(kind) { this.kind = kind; this.onText = () => {}; this.mode = 'auto'; this.value = 0; }
  async open() {}
  async close() {}
  async write(text) {
    const line = text.trim();
    let out = '';
    if (/^S+$/.test(line)) out = '';
    else if (/^getGeoidUndulation/i.test(line)) out = `$R: getGeoidUndulation\r\n  GeoidUndulation, ${this.mode}, ${this.value.toFixed(4)}\r\n`;
    else if (/^setGeoidUndulation/i.test(line)) {
      if (this.kind === 'login') out = '$R? setGeoidUndulation: Not authorized!\r\n';
      else {
        const m = line.match(/,\s*(auto|manual)\s*(?:,\s*(-?[\d.]+))?/i);
        this.mode = m[1].toLowerCase();
        if (m[2] !== undefined) this.value = parseFloat(m[2]);
        out = `$R: ${line}\r\n  GeoidUndulation, ${this.mode}, ${this.value.toFixed(4)}\r\n`;
      }
    } else if (/^exeCopyConfigFile/i.test(line)) out = `$R: ${line}\r\n  CopyConfigFile, Current, Boot\r\n`;
    else if (/^exeNMEAOnce/i.test(line)) out = `$R: ${line}\r\n$GPGGA,170001.00,2720.1830,N,08232.4520,W,4,24,0.6,7.632,M,-28.843,M,1.0,0000*5E\r\n`;
    else out = `$R? ${line}: Invalid command!\r\n`;
    setTimeout(() => this.onText(out + 'USB1>'), 120);
  }
}

export class Receiver {
  constructor(transport) {
    this.t = transport;
    this.buf = '';
    this.log = [];
    this.portName = 'USB1';
    this.t.onText = (text) => { this.buf += text; };
  }

  async _waitFor(test, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (test(this.buf)) return true;
      await new Promise((r) => setTimeout(r, 40));
    }
    return false;
  }

  // Put the port in command mode and wait for its prompt, for example "USB1>".
  async start() {
    await this.t.open();
    for (let attempt = 0; attempt < 3; attempt++) {
      this.buf = '';
      await this.t.write('SSSSSSSSSS\r\n');
      if (await this._waitFor((b) => /(USB|COM|IP|BT)\d+>\s*$/.test(b), 1500)) {
        this.portName = this.buf.match(/((?:USB|COM|IP|BT)\d+)>\s*$/)[1];
        return true;
      }
    }
    return false;
  }

  // Send one command. Returns { ok, text }. The chip answers "$R: ..." when it accepts a command
  // and "$R? ..." when it refuses, then prints its prompt again.
  async command(text, ms = 4000) {
    this.buf = '';
    await this.t.write(text + '\r\n');
    const done = await this._waitFor((b) => /\$R[:?]/.test(b) && /(USB|COM|IP|BT)\d+>\s*$/.test(b), ms);
    const reply = this.buf;
    this.log.push(`> ${text}\n${reply.trim()}`);
    if (!done) return { ok: false, text: reply, silent: true };
    return { ok: /\$R:/.test(reply) && !/\$R\?/.test(reply), text: reply };
  }

  async readGeoid() {
    const r = await this.command('getGeoidUndulation');
    const m = r.text.match(/GeoidUndulation,\s*(auto|manual)\s*,\s*(-?[\d.]+)/i);
    return m ? { mode: m[1].toLowerCase(), value: parseFloat(m[2]) } : null;
  }

  // Ask for one GGA sentence. Returns { lat, lon } when the receiver has a position.
  async readPosition() {
    const r = await this.command(`exeNMEAOnce, ${this.portName}, GGA`, 5000);
    const m = r.text.match(/\$G[A-Z]GGA,[^,]*,(\d{2})([\d.]+),([NS]),(\d{3})([\d.]+),([EW]),(\d)/);
    if (!m || m[7] === '0') return null;
    const lat = (parseInt(m[1], 10) + parseFloat(m[2]) / 60) * (m[3] === 'S' ? -1 : 1);
    const lon = (parseInt(m[4], 10) + parseFloat(m[5]) / 60) * (m[6] === 'W' ? -1 : 1);
    return { lat, lon };
  }

  // Set the value, save it so it survives power off, and read it back.
  async setGeoid(mode, value) {
    const set = await this.command(mode === 'manual' ? `setGeoidUndulation, manual, ${value.toFixed(3)}` : 'setGeoidUndulation, auto');
    if (!set.ok) return { ok: false, refused: set.text };
    const save = await this.command('exeCopyConfigFile, Current, Boot', 8000);
    if (!save.ok) return { ok: false, refused: save.text, notSaved: true };
    const now = await this.readGeoid();
    const match = now && now.mode === mode && (mode === 'auto' || Math.abs(now.value - value) < 0.0015);
    return { ok: !!match, now };
  }

  async close() { await this.t.close(); }
}

// ---------------------------------------------------------------- page

const $ = (id) => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const params = new URLSearchParams(location.search);
const sim = params.get('sim');
let rx = null;
let wanted = null;   // { lat, lon, value }

function notice(id, kind, html) {
  const el = $(id);
  el.className = `notice ${kind}`;
  el.innerHTML = html;
}

function describe(g) {
  if (!g) return 'could not be read';
  return g.mode === 'auto' ? 'Receiver default (not corrected)' : `${g.value.toFixed(3)} m, set by hand`;
}

function refusedHelp(text) {
  if (/authoriz|access|log ?in|permission/i.test(text)) {
    return 'The receiver asked for a login on this cable. Open <b>192.168.3.1</b> in this browser, create a user with the factory login '
      + '(<code>RxAdmin</code> / <code>S3pt3ntr10</code>), and then try again. If that does not work, send us the details below.';
  }
  return 'The receiver did not accept the command. Please send us the details below.';
}

async function connect(allPorts) {
  show('connect-error', false);
  try {
    let transport;
    if (sim) transport = new SimTransport(sim);
    else {
      const port = await navigator.serial.requestPort({ filters: allPorts ? [] : [{ usbVendorId: SEPTENTRIO_USB_VENDOR }] });
      transport = new SerialTransport(port);
      transport.onLost = () => { notice('connect-error', 'error', 'The cable was unplugged. Plug it back in and connect again.'); show('connect-error'); reset(); };
    }
    $('btn-connect').disabled = true;
    $('btn-connect').textContent = 'Connecting...';
    rx = new Receiver(transport);
    if (!(await rx.start())) {
      await rx.close();
      rx = null;
      throw new Error('That port did not answer like a receiver. Try the other port in the list. If the unit has just been switched on, give it 30 seconds.');
    }
    const g = await rx.readGeoid();
    $('now-value').textContent = describe(g);
    show('view-connect', false);
    show('view-set');
    show('undo-row', !!g && g.mode === 'manual');
    // A link from support can carry the work area: ?lat=27.3364&lon=-82.5307
    const linkLat = parseFloat(params.get('lat')), linkLon = parseFloat(params.get('lon'));
    if (isFinite(linkLat) && isFinite(linkLon)) {
      $('lat').value = String(linkLat);
      $('lon').value = String(linkLon);
      $('pos-source').textContent = 'Filled in for your area.';
      await lookup();
      return;
    }
    // Otherwise offer the receiver's own position when it has one
    const pos = await rx.readPosition();
    if (pos) {
      $('lat').value = pos.lat.toFixed(5);
      $('lon').value = pos.lon.toFixed(5);
      $('pos-source').textContent = 'Filled in from the receiver.';
      await lookup();
    }
  } catch (e) {
    if (e && e.name === 'NotFoundError') { show('not-listed'); }   // picker closed without a choice
    else { notice('connect-error', 'error', e.message || String(e)); show('connect-error'); }
  } finally {
    $('btn-connect').disabled = false;
    $('btn-connect').textContent = 'Connect The Receiver';
  }
}

function reset() {
  rx = null;
  wanted = null;
  show('view-set', false);
  show('view-done', false);
  show('view-connect');
}

async function lookup() {
  show('lookup-error', false);
  show('result', false);
  wanted = null;
  $('btn-set').disabled = true;
  const lat = parseFloat($('lat').value), lon = parseFloat($('lon').value);
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    notice('lookup-error', 'error', 'Type the latitude and longitude as numbers, for example 27.336 and -82.531. West is negative.');
    show('lookup-error');
    return;
  }
  if (lon > 0 && lat > 20 && lat < 60) {
    notice('lookup-error', 'info', 'That longitude is in the eastern hemisphere. In the United States the longitude is negative, for example -82.531.');
    show('lookup-error');
  }
  try {
    const value = await geoid18(lat, lon);
    wanted = { lat, lon, value };
    $('result-value').textContent = `${value.toFixed(3)} m`;
    $('result-where').textContent = `GEOID18 at ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    show('result');
    $('btn-set').disabled = false;
  } catch (e) {
    notice('lookup-error', 'error', e.message);
    show('lookup-error');
  }
}

async function apply(mode) {
  show('set-error', false);
  const btn = mode === 'manual' ? $('btn-set') : $('btn-undo');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    const r = await rx.setGeoid(mode, wanted ? wanted.value : 0);
    if (!r.ok) {
      const why = r.refused ? refusedHelp(r.refused) : 'The receiver took the command but reads back a different value. Please send us the details below.';
      notice('set-error', 'error', why + `<details><summary>Details for support</summary><pre>${rx.log.join('\n\n').replace(/[<&]/g, (c) => ({ '<': '&lt;', '&': '&amp;' }[c]))}</pre></details>`);
      show('set-error');
      return;
    }
    $('done-value').textContent = describe(r.now);
    $('done-title').textContent = mode === 'manual' ? 'The Geoid Is Set And Saved.' : 'The Receiver Is Back On Its Default.';
    show('done-next', mode === 'manual');
    show('view-set', false);
    show('view-done');
  } catch (e) {
    notice('set-error', 'error', e.message || String(e));
    show('set-error');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function init() {
  const supported = sim || ('serial' in navigator);
  if (!supported) {
    notice('browser-hint', 'info', 'This page needs Chrome or Edge on a Windows, Mac, Linux or ChromeOS computer. Phones and tablets cannot reach the receiver over USB.');
    show('browser-hint');
    $('btn-connect').disabled = true;
  }
  $('btn-connect').addEventListener('click', () => connect(false));
  $('btn-connect-any').addEventListener('click', (e) => { e.preventDefault(); connect(true); });
  $('btn-lookup').addEventListener('click', lookup);
  $('btn-here').addEventListener('click', () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition((p) => {
      $('lat').value = p.coords.latitude.toFixed(5);
      $('lon').value = p.coords.longitude.toFixed(5);
      $('pos-source').textContent = 'Filled in from this computer.';
      lookup();
    }, () => { notice('lookup-error', 'info', 'The browser did not share a location. Type the latitude and longitude instead.'); show('lookup-error'); });
  });
  $('btn-set').addEventListener('click', () => apply('manual'));
  $('btn-undo').addEventListener('click', () => apply('auto'));
  $('btn-another').addEventListener('click', async () => { if (rx) await rx.close(); reset(); });
  for (const id of ['lat', 'lon']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') lookup(); });
}

if (typeof document !== 'undefined') init();
