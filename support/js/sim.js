// A simulated unit for trying the page without hardware. Same interface as SerialLink.
// Open the page with ?sim=tx2, ?sim=fpx or ?sim=torch.
// The FPX-T has a tilt sensor: add &tilt=works, stuck, nofix, half, drops, missing, off or
// failed to try each outcome of the Tilt Test.

const PROFILES = {
  tx2: {
    brand: 'SparkPNT', product: 'TX2', version: 'v3.4-Sep 17 2026', mode: 'Rover',
    bt: 'Low-Energy', name: 'SparkPNT TX2-C3F107', serial: 'C3F1', deviceId: 'C3F1A2B4C607', btType: 1,
    battery: 78, voltage: 3.98, sd: null, gnssLine: 'LG290P version: v2.1 - 2026/02/14 10:22:41 LG290P03AANR02A01S',
    moduleId: 'LG290P03AANR02A01S', chip: 'LG290P',
    subsystems: null, gnssVersion: '2.1', fixState: 'RTK Fix', acc: 0.014, siv: 27,
    ntrip: 1, caster: 'rtk2go.com', mount: 'SPARKPNT1', wifi: 'OfficeWiFi', resets: 4, uptime: 1234,
    changed: [['enableNtripClient', 'bool', 'true'], ['ntripClientMountPoint', 'char[50]', '"SPARKPNT1"'], ['wifiNetwork_0SSID', 'char[50]', '"OfficeWiFi"'], ['wifiNetwork_0Password', 'char[50]', '"hunter2"']],
  },
  fpx: {
    brand: 'SparkPNT', product: 'FPX-T', version: 'd3.4-Sep 3 2026', mode: 'Rover',
    bt: 'Low-Energy', name: 'SparkPNT FPX-T-896206', serial: '8962', deviceId: '896206AB3306', btType: 1,
    battery: 14, voltage: 3.62, sd: 'Offline', gnssLine: 'ZED firmware: HPG 2.00', moduleId: 'ZED-X20P', chip: 'ZED-X20P',
    subsystems: null, gnssVersion: 'HPG 2.00', fixState: '3D Fix', acc: 1.9, siv: 11,
    updateTo: { from: '2.0', to: '2.10', line: 'ZED firmware: HPG 2.10', version: 'HPG 2.10' },
    ntrip: 1, caster: 'ntrip.example.net', mount: 'MOUNT1', wifi: '', resets: 31, uptime: 95, ntripStatus: 'Disconnected',
    chargeRate: -3,
    changed: [['enableEspNow', 'bool', 'true'], ['enableNtripClient', 'bool', 'true'], ['ntripClientCasterHost', 'char[50]', '"ntrip.example.net"'], ['minElev', 'uint8_t', '30'], ['dataPortBaud', 'uint32_t', '115200'], ['constellation_GLONASS', 'tUbxConst', '0']],
    enableLogging: 1, minElev: 30,
  },
  torch: {
    brand: 'SparkPNT', product: 'Torch', rtkPrefix: true, version: 'v3.3-Apr 17 2026', mode: 'Base',
    bt: null, name: null, serial: '7A2B', deviceId: '7A2B55D01003', btType: 3,
    battery: 55, voltage: 3.81, sd: null, gnssLine: 'UM980 firmware: R4.10Build11833', moduleId: 'UM980', chip: 'UM980',
    subsystems: null, gnssVersion: 'R4.10Build11833', fixState: null, acc: 0, siv: 19,
    ntrip: 0, caster: '', mount: '', wifi: '', resets: 2, uptime: 4000, lora: '2.0.2',
    changed: [['bluetoothRadioType', 'tBtRadio', '3'], ['enableLora', 'bool', 'true']],
    old: true,
  },
};

const menu = (p) => [
  '',
  `${p.brand} ${p.rtkPrefix ? 'RTK ' : ''}${p.product} ${p.version}`,
  `Mode: ${p.mode}`,
  p.btType === 3 ? '** Bluetooth Turned Off **' : `** Bluetooth ${p.bt} broadcasting as: ${p.name} **`,
  'Menu: Main',
  '1) Configure GNSS Receiver', '2) Configure GNSS Messages', '3) Configure Base', '4) Configure Ports',
  ...(p.product === 'Torch' ? [] : ['5) Configure Logging']),
  '6) Configure WiFi', '7) Configure TCP/UDP', 'f) Firmware Update', 'i) Configure Corrections Priorities',
  'p) Configure PointPerfect', 'r) Configure Radios', 's) Configure System', 't) Configure Instrument Setup',
  'u) Configure User Profiles', '+) Enter Command Line Mode', 'x) Exit',
];

const systemMenu = (p) => [
  '', 'System Status', '10/22/2026 15:04:31',
  `Fuel Gauge: Online - Batt (${p.battery}%) / Voltage: ${p.voltage.toFixed(2)}V`,
  ...(p.sd ? [`microSD: ${p.sd}`] : []),
  `Bluetooth ${p.btType === 3 ? 'Off' : 'Low Energy'} (${p.serial})${p.btType === 3 ? '' : ': Not Connected'}`,
  `System Uptime: 0 ${String(Math.floor(p.uptime / 3600)).padStart(2, '0')}:${String(Math.floor((p.uptime % 3600) / 60)).padStart(2, '0')}:${String(p.uptime % 60).padStart(2, '0')}.120 (Resets: ${p.resets})`,
  ...(p.ntrip && p.mode === 'Rover' ? [`NTRIP Client ${p.ntripStatus || 'Connected'} - ${p.caster}/${p.mount}:2101`] : []),
  'Filtered by parser: 12 NMEA / 0 RTCM / 0 UBX',
  '', 'Menu: System', '-----  Mode Switch  -----', `Mode: ${p.mode}`,
  'A) Switch to Base mode using Base Assist', 'B) Switch to Base mode', 'C) Switch to Base Caster mode',
  'R) Switch to Rover mode', 'W) Switch to Web Config mode', 'S) Shut down',
  '-----  Settings  -----', 'a) Automatic device reboot in minutes: Disabled', 'd) Debug software',
  'e) Echo User Input: On', 'h) Debug hardware', 'p) Configure periodic print messages',
  'r) Reset all settings to default', 'u) Printed measurement units: Meters', 'x) Exit',
];

const gnssMenu = (p) => [
  '', 'Menu: GNSS Receiver', `GNSS Version: ${p.gnssLine}`, `Module ID: ${p.moduleId}`,
  '1) Set measurement rate in Hz: 4.00000', '2) Set measurement rate in seconds between measurements: 0.25000',
  '3) Set dynamic model: Portable', '4) Set Constellations', `5) Minimum elevation for a GNSS satellite to be used in fix (degrees): ${p.minElev || 10}`,
  '6) Minimum satellite signal level for navigation (dBHz): 6', 'x) Exit',
];

const fwMenu = (p) => [
  '', 'Menu: Firmware Update', `Current firmware: ${p.version}`,
  'a) Automatic firmware updates: Disabled', 'c) Check for product firmware updates: Not requested',
  'd) Enable developer options', 'P) Update to latest product specific firmware', 'q) Cancel check and update requests',
  `u) Run system update: ${p.updateRequested ? 'Requested' : 'Not Requested'}`, 'x) Exit',
];

// Over "Bluetooth" (via = 'ble') the simulated unit behaves like the real command channel:
// no menus, $SP sentences answered directly, NMEA GGA and GST once a second, and a restart
// drops the link.
export class SimLink {
  constructor(profileName = 'tx2', via = 'usb', tilt = 'works') {
    this.via = via;
    this.tiltScenario = tilt || 'works';
    this.tiltStarted = null;
    this.plugged = via !== 'ble';
    this.kind = via === 'ble' ? 'ble' : 'sim';
    this.sim = true;
    this.profile = JSON.parse(JSON.stringify(PROFILES[profileName] || PROFILES.tx2));
    this.profileName = profileName;
    this.connected = false;
    this.rxBytes = 0; this.txBytes = 0; this.nonPrintable = 0; this.nmeaLines = 0;
    this._buf = '';
    this._lineHandlers = new Set(); this._rawHandlers = new Set(); this._closeHandlers = new Set(); this._nmeaHandlers = new Set();
    this.state = 'idle';
    this._inputBuf = '';
    this._timer = null;
  }

  static supported() { return true; }
  async requestPort() {
    if (this.via === 'ble') return { name: this.profile.name || `SparkPNT ${this.profile.product}-SIM`, id: 'sim', sim: true };
    return { getInfo: () => ({ usbVendorId: 0, usbProductId: 0 }), sim: true };
  }
  info() {
    if (this.via === 'ble') return { sim: this.profileName, bluetoothName: this.profile.name || `SparkPNT ${this.profile.product}-SIM`, bluetoothId: 'sim' };
    return { sim: this.profileName };
  }
  label() { return `simulated ${this.profile.product}`; }
  partial() { return this._buf; }
  // Battery test hook: the page tells the simulated unit when the charger goes in or out.
  plug(on) { this.plugged = !!on; }
  // Tilt test hook: the page tells the simulated unit when the person walks outside.
  tiltStart() { this.tiltStarted = Date.now(); }

  // Fix state and tilt state for the chosen scenario, a few seconds apart instead of minutes.
  _tiltNow() {
    const p = this.profile;
    const sc = this.tiltScenario;
    if (!p.product.endsWith('-T')) return { fix: p.fixState, tilt: 0, enabled: true };
    if (sc === 'missing') return { fix: p.fixState, tilt: 0, enabled: true };
    if (sc === 'off') return { fix: p.fixState, tilt: 1, enabled: false };
    if (sc === 'failed') return { fix: p.fixState, tilt: 1, enabled: true };
    if (this.tiltStarted === null) return { fix: p.fixState, tilt: 3, enabled: true };
    const e = (Date.now() - this.tiltStarted) / 1000;
    if (sc === 'nofix') return { fix: 'RTK Float', tilt: 3, enabled: true };
    if (sc === 'nocorr') return { fix: '3D Fix', tilt: 3, enabled: true };
    let fix = e < 4 ? 'RTK Float' : 'RTK Fix';
    let tilt = 3;
    if (sc === 'half') tilt = e < 9 ? 3 : 4;
    else if (sc === 'works') tilt = e < 9 ? 3 : e < 13 ? 4 : 5;
    else if (sc === 'drops') {
      tilt = e < 9 ? 3 : e < 13 ? 4 : e < 17 ? 5 : e < 23 ? 3 : 5;
      if (e >= 17 && e < 20) fix = 'RTK Float';
    }
    return { fix, tilt, enabled: true };
  }

  onLine(fn) { this._lineHandlers.add(fn); return () => this._lineHandlers.delete(fn); }
  onRaw(fn) { this._rawHandlers.add(fn); return () => this._rawHandlers.delete(fn); }
  onNmea(fn) { this._nmeaHandlers.add(fn); return () => this._nmeaHandlers.delete(fn); }
  onClose(fn) { this._closeHandlers.add(fn); return () => this._closeHandlers.delete(fn); }

  async open() {
    this.connected = true;
    if (this.via === 'ble') { this.state = 'cli'; this._inputBuf = ''; }
    this._timer = setInterval(() => this._tick(), this.via === 'ble' ? 1000 : 2000);
  }

  async close() {
    this.connected = false;
    clearInterval(this._timer);
  }

  _tick() {
    if (!this.connected) return;
    const p = this.profile;
    const fixState = this._tiltNow().fix;
    if (this.via === 'ble') {
      const q = { 'RTK Fix': 4, 'RTK Float': 5, 'DGPS Fix': 2, '3D Fix': 1 }[fixState] ?? 0;
      const cs = (b) => { let c = 0; for (const ch of b) c ^= ch.charCodeAt(0); return c.toString(16).toUpperCase().padStart(2, '0'); };
      const gga = `GNGGA,150431.00,2723.12345,N,08232.12345,W,${p.mode === 'Rover' ? q : 1},${p.siv},0.8,12.3,M,-27.0,M,,`;
      const sd = (p.acc ? p.acc * (0.9 + Math.random() * 0.2) / 1.4142 : 0).toFixed(3);
      const gst = `GNGST,150431.00,1.2,0.01,0.01,0,${sd},${sd},0.02`;
      for (const s of [gga, gst]) { this.nmeaLines++; for (const fn of this._nmeaHandlers) fn(`$${s}*${cs(s)}`); }
      return;
    }
    if (this.state !== 'idle') return;
    if (p.mode === 'Rover') {
      const acc = p.acc ? (p.acc * (0.9 + Math.random() * 0.2)).toFixed(3) : '0.000';
      this._emit(`Rover Accuracy (m): ${acc}, SIV: ${p.siv} GNSS State: ${fixState || 'No Fix'}`);
    } else {
      this._emit(`Base Mode - SIV: ${p.siv}`);
    }
  }

  _emit(line) {
    const text = line + '\r\n';
    this.rxBytes += text.length;
    for (const fn of this._rawHandlers) fn(text);
    if (line.length) for (const fn of this._lineHandlers) fn(line);
  }
  _emitAll(lines) { for (const l of lines) this._emit(l); }

  async write(text) {
    this.txBytes += text.length;
    await new Promise((r) => setTimeout(r, 30));
    if (this.via === 'ble') {
      this._inputBuf += text;
      const parts = this._inputBuf.split(/\r\n|\r|\n/);
      this._inputBuf = parts.pop();
      for (const cmd of parts) {
        if (!cmd.length) continue;
        setTimeout(() => this._cli(cmd), 250); // one round trip on a real unit is about 350 ms
      }
      return;
    }
    for (const ch of text) {
      if (this.state === 'idle') {
        this.state = 'main';
        this._inputBuf = '';
        this._emitAll(menu(this.profile));
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        const cmd = this._inputBuf; this._inputBuf = '';
        if (cmd.length || this.state === 'cli') this._handle(cmd);
      } else this._inputBuf += ch;
    }
  }

  _handle(cmd) {
    const p = this.profile;
    const s = this.state;
    if (s === 'cli') return this._cli(cmd);
    if (s === 'main') {
      if (cmd === 's') { this.state = 'system'; this._emitAll(systemMenu(p)); }
      else if (cmd === '1') { this.state = 'gnss'; this._emitAll(gnssMenu(p)); }
      else if (cmd === 'f') { this.state = 'firmware'; this._emitAll(fwMenu(p)); }
      else if (cmd === '+') { this.state = 'cli'; this._emit('COMMAND MODE'); }
      else if (cmd === 'x') { this.state = 'idle'; if (p.updateRequested) this._runUpdate(); }
      else { this._emit(`Unknown choice: ${cmd}`); this._emitAll(menu(p)); }
      return;
    }
    if (s === 'system') {
      if (cmd === 'x') { this.state = 'main'; this._emitAll(menu(p)); }
      else if (cmd === 'R') { p.mode = 'Rover'; this._emitAll(systemMenu(p)); }
      else if (cmd === 'B') { p.mode = 'Base'; this._emitAll(systemMenu(p)); }
      else if (cmd === 'r') { this.state = 'confirm-reset'; this._emit(''); this._emit("Resetting to factory defaults. Press 'y' to confirm:"); }
      else { this._emit(`Unknown choice: ${cmd}`); this._emitAll(systemMenu(p)); }
      return;
    }
    if (s === 'confirm-reset') {
      if (cmd === 'y') { this._emit('Settings erased successfully. Rebooting. Goodbye!'); this._reboot(); }
      else { this._emit('Reset aborted'); this.state = 'system'; this._emitAll(systemMenu(p)); }
      return;
    }
    if (s === 'gnss') { if (cmd === 'x') { this.state = 'main'; this._emitAll(menu(p)); } else this._emitAll(gnssMenu(p)); return; }
    if (s === 'firmware') {
      if (cmd === 'x') { this.state = 'main'; this._emitAll(menu(p)); }
      else if (cmd === 'P') { p.updateRequested = true; this._emitAll(fwMenu(p)); }
      else if (cmd === 'q') { p.updateRequested = false; this._emitAll(fwMenu(p)); }
      else this._emitAll(fwMenu(p));
    }
  }

  // What a real unit prints for "P" once its menus are closed (FPX-T, firmware 3.5): it joins
  // WiFi, writes each newer part and restarts. With no WiFi name saved it gives up.
  _runUpdate() {
    const p = this.profile;
    p.updateRequested = false;
    const say = (ms, lines) => setTimeout(() => { if (this.connected) this._emitAll([].concat(lines)); }, ms);
    say(300, 'Scanning for WiFi...');
    // Like a real unit: no network, or a network without its password, never gets online.
    if (!p.wifi || (p.wifiPass ?? 'x') === '' || /^wrong/i.test(p.wifi)) {
      say(2500, ['WiFi STA: No matching remote AP found!', 'Firmware update failed to connect to the network within 10000 mS, increase wifiConnectTimeoutMs', '$SPEXE,UPDATEFIRMWARE,ERROR,No Internet*15']);
      return;
    }
    say(1500, `WiFi: Station online (${p.wifi}: 192.168.1.50)`);
    const up = p.updateTo;
    if (!up) { say(3000, 'No firmware was updated, not rebooting'); return; }
    say(2500, [`GNSS (${p.chip}) entering bootloader mode...`, `GNSS (${p.chip}) updating from v${up.from} to v${up.to}`]);
    for (let i = 1; i <= 20; i++) say(2500 + i * 200, `GNSS (${p.chip}) Update Progress: [${'#'.repeat(i)}${'-'.repeat(20 - i)}] ${i * 5}%`);
    setTimeout(() => {
      if (!this.connected) return;
      p.gnssLine = up.line; p.gnssVersion = up.version; p.updateTo = null;
      this._emitAll([`GNSS (${p.chip}) firmware update completed successfully`, 'Rebooting. Goodbye!']);
      this._reboot();
    }, 7000);
  }

  _reboot() {
    if (this.via === 'ble') {
      this.profile.uptime = 0; this.profile.resets += 1;
      setTimeout(() => {
        this.connected = false;
        clearInterval(this._timer);
        for (const fn of this._closeHandlers) fn(new Error('Bluetooth disconnected'));
      }, 300);
      return;
    }
    this.state = 'idle';
    setTimeout(() => {
      this._emit('rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)');
      this._emit('configsip: 0, SPIWP:0xee');
      this.profile.uptime = 0; this.profile.resets += 1;
    }, 500);
  }

  _cli(cmd) {
    const p = this.profile;
    if (cmd === 'x' || cmd === 'exit') {
      if (this.via === 'ble') { this._emit('$SP,ERROR,Bad command structure or checksum*00'); return; }
      this._emit('Exiting command mode'); this.state = 'main'; this._emitAll(menu(p)); return;
    }
    const body = cmd.startsWith('$') ? cmd.slice(1).replace(/\*[0-9A-Fa-f]{2}$/, '') : cmd;
    const parts = body.split(',');
    const frame = (b) => { let cs = 0; for (const c of b) cs ^= c.charCodeAt(0); return `$${b}*${cs.toString(16).toUpperCase().padStart(2, '0')}`; };
    const reply = (b) => this._emit(frame(b));
    const values = this._values();
    if (parts[0] === 'SPGET') {
      const k = parts[1];
      if (k === 'changedSettings') {
        // Every real unit lists its identity and two values the firmware rewrites on first start.
        const always = [
          ['deviceName', 'char[20]', `"${p.product}"`], ['deviceId', 'char[13]', `"${p.deviceId}"`], ['profileNumber', 'uint8_t', '0'],
          ['espFirmwareVersion', 'char[20]', `"${p.version}"`], ['clearBtPairings', 'bool', 'false'], ['profileName', 'char[50]', '"Profile1"'],
        ];
        for (const [n, t, v] of [...always, ...p.changed]) reply(`SPLST,${n},${t},${v}`);
        reply(`SPGET,changedSettings,${always.length + p.changed.length},OK`);
      } else if (k in values) {
        const v = values[k];
        reply(typeof v === 'string' ? `SPGET,${k},"${v}"` : `SPGET,${k},${v}`);
      } else reply(`SPGET,${k},,ERROR,Unknown setting`);
    } else if (parts[0] === 'SPSET') {
      const k = parts[1], v = parts.slice(2).join(',');
      if (k === 'bluetoothRadioType') p.btType = +v;
      if (k === 'setState') p.mode = ['Rover', 'Base', 'NTP', 'Base Caster', 'Base Assist'][+v] || p.mode;
      if (k === 'wifiNetwork_0SSID') p.wifi = v.replace(/^"|"$/g, '');
      if (k === 'wifiNetwork_0Password') p.wifiPass = v.replace(/^"|"$/g, '');
      reply(/^-?\d+(\.\d+)?$/.test(v) ? `SPSET,${k},${v},OK` : `SPSET,${k},"${v}",OK`);
    } else if (parts[0] === 'SPEXE') {
      const c = parts[1];
      if (c === 'REBOOT') { reply('SPEXE,REBOOT,OK'); this._reboot(); }
      else if (c === 'FACTORYRESET') { reply('SPEXE,FACTORYRESET,OK'); this._reboot(); }
      else if (c === 'UPDATEFIRMWARE') reply('SPEXE,UPDATEFIRMWARE,ERROR,No Internet');
      else if (['SAVE', 'APPLY', 'EXIT', 'LIST'].includes(c)) { reply(`SPEXE,${c},OK`); if (c === 'EXIT') { this.state = 'main'; this._emitAll(menu(p)); } }
      else reply(`SPEXE,${c},ERROR,Unknown command`);
    } else reply('SP,ERROR,Bad command structure or checksum');
  }

  _values() {
    const p = this.profile;
    const v = {
      espFirmwareVersion: p.version,
      gnssModuleInfo: p.moduleId,
      deviceName: p.product,
      setState: p.mode === 'Rover' ? 0 : 1,
      deviceId: p.deviceId,
      bluetoothId: p.deviceId.slice(0, 12),
      batteryLevelPercent: p.battery,
      batteryVoltage: p.voltage,
      bluetoothRadioType: p.btType,
      lastState: p.mode === 'Rover' ? 0 : 1,
      enableLogging: p.enableLogging || 0,
      enableNtripClient: p.ntrip,
      ntripClientCasterHost: p.caster,
      ntripClientCasterPort: 2101,
      ntripClientMountPoint: p.mount,
      ntripClientCasterUser: p.ntrip ? 'user@example.com' : '',
      wifiNetwork_0SSID: p.wifi,
      wifiNetwork_0Password: p.wifiPass ?? (p.wifi ? 'hunter2' : ''),
      wifiNetwork_1SSID: '',
      pointPerfectService: 0,
      measurementRateMs: 250,
      minElev: p.minElev || 10,
      minCN0: 6,
      dynamicModel: 0,
      antennaHeight: 1800,
      profileNumber: 0,
      enableGnssToUsbSerial: 0,
      enableAutoFirmwareUpdate: 0,
      csvUrl: 'https://raw.githubusercontent.com/sparkfun/SparkFun_RTK_Everywhere_Firmware_Binaries/main/RTK-Everywhere-Variants.csv',
      enablePrintRoverAccuracy: 1,
    };
    // Battery test: over USB the computer powers the unit; over Bluetooth the page says when
    // the charger goes in. The "with problems" unit never takes charge.
    const charging = this.plugged && (p.chargeRate ?? 22) > 0;
    if (charging) v.batteryVoltage = +(p.voltage + 0.12).toFixed(2);
    if (!p.old) v.batteryChargingPercentPerHour = this.plugged ? (p.chargeRate ?? 22) : -3;
    if (!p.old) {
      v.gnssFirmwareVersion = p.gnssVersion;
      const tilt = this._tiltNow();
      v.tiltState = tilt.tilt;
      if (p.product.endsWith('-T')) v.enableTiltCompensation = tilt.enabled ? 1 : 0;
    }
    if (p.lora) v.loraFirmwareVersionStr = p.lora;
    return v;
  }
}
