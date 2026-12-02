// Tilt: does tilt compensation start on this unit?
//
// The unit reports a tilt state number:
//   0  no tilt sensor on record
//   1  off: Tilt Compensation is turned off, or the sensor did not answer its setup
//   3  ready: the sensor is set up and waits for RTK FIX and for the pole to be rocked
//   4  first step done (one beep)
//   5  correcting: tilt is on (a longer beep, then a short beep every 10 seconds)
// The unit only moves past 3 outdoors, with RTK FIX, while the pole is rocked. So one reading
// indoors says whether the sensor works at all, and a watch outdoors says where it stops.

import { sleep } from './receiver.js?v=1796242727';

export const TILT_WORDS = { 0: 'Sensor Not Found', 1: 'Off', 2: 'Not Running', 3: 'Ready', 4: 'First Step Done', 5: 'Tilt On', 6: 'Stopping' };

const num = (r) => (r && !r.error && r.value !== '' && r.value !== undefined && !Number.isNaN(+r.value) ? +r.value : null);
const bool = (r) => (!r || r.error || r.value === '' || r.value === undefined ? null : r.value === '1' || r.value === 'true');

export function tiltWord(state) {
  return state === null || state === undefined ? 'Not Reported' : TILT_WORDS[state] || `State ${state}`;
}

// The fix state in the page's own words.
export function fixWord(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (/rtk fix/i.test(s)) return 'RTK FIX';
  if (/rtk float/i.test(s)) return 'RTK FLOAT';
  if (/ppp converging/i.test(s)) return 'PPP CONVERGING';
  if (/ppp/i.test(s)) return 'PPP';
  if (/dgps/i.test(s)) return 'DGNSS';
  if (/3d fix/i.test(s)) return 'GNSS';
  if (/no fix/i.test(s)) return 'NO FIX';
  return s.toUpperCase();
}

const FIX_RANK = ['NO FIX', 'GNSS', 'DGNSS', 'PPP CONVERGING', 'PPP', 'RTK FLOAT', 'RTK FIX'];

export function fmtSpan(seconds) {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}

// Is this a model with a tilt sensor?
export function hasTilt(snap) {
  const p = (snap?.header?.product || '').trim().toUpperCase();
  if (/-T$/.test(p) || p === 'TORCH') return true;
  if (/IMU:/i.test(snap?.cli?.subsystemVersions?.value || '')) return true;
  const st = num(snap?.cli?.tiltState);
  return st !== null && st >= 2;
}

// What the last check read about tilt.
export function tiltReading(snap) {
  return {
    state: num(snap?.cli?.tiltState),
    enabled: bool(snap?.cli?.enableTiltCompensation),
    antennaHeight: num(snap?.cli?.antennaHeight),
    base: /base/i.test(snap?.header?.mode || ''),
  };
}

// A fresh reading, straight from the unit.
export async function readTilt(rx, base = false) {
  return {
    state: num(await rx.get('tiltState')),
    enabled: bool(await rx.get('enableTiltCompensation')),
    antennaHeight: num(await rx.get('antennaHeight')),
    base,
  };
}

// What one reading says in plain words: { level, title, detail }, or null when there is
// nothing to say. `stops` is true when the reading alone settles the question, so a watch
// outdoors would add nothing.
export function judgeReading(r) {
  if (!r || r.state === null) return null;
  if (r.state === 0) {
    return { level: 'bad', stops: true, title: 'The unit has no tilt sensor on record', detail: 'The unit looked for its tilt sensor and did not find one, so tilt cannot start. On a model sold with tilt, send us the report.' };
  }
  if (r.state === 1 || r.state === 2) {
    if (r.enabled === false) {
      return { level: 'warn', stops: true, title: 'Tilt Compensation is turned off', detail: 'Tilt cannot start while this setting is off. Turn Tilt Compensation on in the unit\'s settings, then run the check again.' };
    }
    return { level: 'bad', stops: true, title: 'The tilt sensor did not start', detail: 'The unit knows it has a tilt sensor but could not set it up when it started. Restart the unit and run the check again. If it reads the same, send us the report.' };
  }
  const short = r.antennaHeight !== null && r.antennaHeight < 500 ? ` The antenna height on the unit is ${r.antennaHeight} mm, which is short for a pole. Tilt uses that height to find the tip.` : '';
  if (r.state === 3) {
    return { level: 'ok', stops: false, title: 'The tilt sensor is ready', detail: `Tilt starts outdoors: after RTK FIX, rock the pole until the unit beeps. The Tilt Test below watches it happen.${short}` };
  }
  if (r.state === 4) {
    return { level: 'info', stops: false, title: 'Tilt is half started', detail: `The first step is done. Keep rocking the pole until the longer beep.${short}` };
  }
  if (r.state === 5) {
    return { level: 'ok', stops: false, title: 'Tilt is on', detail: `The unit is correcting for the tilt of the pole right now.${short}` };
  }
  return null;
}

// Watches the unit. Returns samples { t, tilt, fix, siv }.
// Over Bluetooth the tilt state comes from the command channel and the fix state from the
// position sentences, both once a second. Over USB the tilt state comes from command mode, and
// the fix state from the status line the unit prints only while its menu is closed, so the
// page steps out of the menu for a moment every `fixEvery` seconds to read it.
export async function watchTilt(rx, { ble, maxSeconds, holdSeconds, fixEvery = 15, samples = [], onSample = () => {}, shouldStop = () => false }) {
  const start = Date.now();
  let fix = null;
  let siv = null;
  let lastFixRead = 0;
  let onSince = null;
  let silent = 0;
  let prevTilt = null;

  const readFixUsb = async () => {
    await rx.exitMenu();
    const mark = Date.now();
    fix = null; siv = null;
    while (Date.now() - mark < 3500) {
      const r = rx.lastLive('rover');
      if (r && r.t >= mark) { fix = fixWord(r.state); siv = r.siv; break; }
      await sleep(100);
    }
    lastFixRead = Date.now();
  };

  for (;;) {
    if (!ble && (Date.now() - lastFixRead > fixEvery * 1000)) await readFixUsb();
    const r = await rx.get('tiltState');
    let tilt = num(r);
    if (tilt === null) {
      silent++;
      if (silent >= 8) throw new Error('the unit stopped answering');
    } else silent = 0;
    // Tilt just dropped: read the fix state now, since a lost fix is the usual reason.
    if (!ble && tilt !== null && prevTilt !== null && tilt < prevTilt) {
      await readFixUsb();
      const again = num(await rx.get('tiltState'));
      if (again !== null) tilt = again;
    }
    if (ble) {
      const live = rx.lastLive('rover');
      const fresh = live && Date.now() - live.t < 5000;
      fix = fresh ? fixWord(live.state) : null;
      siv = fresh ? live.siv : null;
    }
    const s = { t: Date.now(), tilt, fix, siv };
    samples.push(s);
    if (tilt !== null) prevTilt = tilt;
    if (tilt === 5) { if (onSince === null) onSince = s.t; } else if (tilt !== null) onSince = null;
    const elapsed = (s.t - start) / 1000;
    onSample(s, Math.min(1, elapsed / maxSeconds), samples);
    if (shouldStop()) break;
    if (elapsed >= maxSeconds) break;
    if (onSince !== null && s.t - onSince >= holdSeconds * 1000) break;
    const next = s.t + 1000;
    while (Date.now() < next && !shouldStop()) await sleep(100);
  }
  return samples;
}

// What a watch showed.
export function summarizeTilt(samples) {
  const known = samples.filter((s) => s.tilt !== null);
  if (!known.length) return { answered: false, count: samples.length };
  const t0 = samples[0].t;
  const fixSeconds = {};
  const tiltSeconds = {};
  const changes = [];
  let rtkFixSeconds = 0;
  let readyInFix = 0;
  let onSeconds = 0;
  let maxTilt = 0;
  let drops = 0;
  let firstFixAt = null;
  let firstRockedAt = null;
  let firstOnAt = null;
  let bestFix = null;
  let anyFix = false;
  let prevTilt = null;
  let prevFix;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dt = i + 1 < samples.length ? Math.min(5, (samples[i + 1].t - s.t) / 1000) : 1;
    const at = Math.round((s.t - t0) / 1000);
    if (s.fix) {
      anyFix = true;
      fixSeconds[s.fix] = (fixSeconds[s.fix] || 0) + dt;
      if (bestFix === null || FIX_RANK.indexOf(s.fix) > FIX_RANK.indexOf(bestFix)) bestFix = s.fix;
      if (s.fix === 'RTK FIX') { rtkFixSeconds += dt; if (firstFixAt === null) firstFixAt = at; }
    }
    if (s.tilt !== null) {
      tiltSeconds[s.tilt] = (tiltSeconds[s.tilt] || 0) + dt;
      if (s.tilt <= 5 && s.tilt > maxTilt) maxTilt = s.tilt;
      if (s.tilt === 3 && s.fix === 'RTK FIX') readyInFix += dt;
      if (s.tilt >= 4 && s.tilt <= 5 && firstRockedAt === null) firstRockedAt = at;
      if (s.tilt === 5) { onSeconds += dt; if (firstOnAt === null) firstOnAt = at; }
      if (prevTilt === 5 && s.tilt !== 5) drops++;
    }
    const fixNow = s.fix || null;
    if (i === 0 || (s.tilt !== null && s.tilt !== prevTilt) || fixNow !== prevFix) {
      changes.push({ at, tilt: s.tilt !== null ? s.tilt : prevTilt, fix: fixNow, siv: s.siv });
    }
    if (s.tilt !== null) prevTilt = s.tilt;
    prevFix = fixNow;
  }
  const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
  return {
    answered: true,
    count: samples.length,
    seconds: Math.round((samples[samples.length - 1].t - t0) / 1000),
    fixKnown: anyFix,
    fixSeconds: round(fixSeconds),
    tiltSeconds: round(tiltSeconds),
    rtkFixSeconds: Math.round(rtkFixSeconds),
    readyInFixSeconds: Math.round(readyInFix),
    onSeconds: Math.round(onSeconds),
    maxTilt,
    endTilt: known[known.length - 1].tilt,
    drops,
    firstFixAt, firstRockedAt, firstOnAt,
    bestFix,
    changes,
  };
}

// Turns a test into a verdict: { level, title, detail }.
// pre is the reading taken before the watch, summary what the watch showed (null when the
// reading alone settled it), stopped is true when the person ended the test early, and
// minFixSeconds is how long the sensor must sit ready in RTK FIX before "did not start" is fair.
export function judgeTilt({ pre, summary, stopped = false, minFixSeconds = 30 }) {
  if (!pre || pre.state === null) {
    return { level: 'info', title: 'This firmware does not report the tilt state', detail: 'Update the firmware from the Firmware tab, then run the test again.' };
  }
  if (pre.base) {
    return { level: 'warn', title: 'The unit is in BASE mode', detail: 'Tilt works in ROVER mode. Switch the unit to rover from the Console tab, then run the test again.' };
  }
  const first = judgeReading(pre);
  if (first && first.stops) return { level: first.level, title: first.title, detail: first.detail };
  if (!summary || !summary.answered) {
    return { level: 'warn', title: 'The unit did not report its tilt state during the test', detail: 'Restart the unit and run the test again. If it stays this way, mention it in the report.' };
  }
  const s = summary;
  if (s.maxTilt >= 5) {
    const after = s.firstOnAt !== null ? `Tilt came on ${fmtSpan(s.firstOnAt)} into the test and was on for ${fmtSpan(s.onSeconds)}.` : '';
    if (!s.drops) return { level: 'ok', title: 'Tilt started and stayed on', detail: `${after} While tilt is on the unit gives a short beep every 10 seconds.` };
    const times = s.drops === 1 ? 'once' : `${s.drops} times`;
    if (s.endTilt === 5) return { level: 'info', title: `Tilt started, dropped ${times}, and came back`, detail: `${after} Tilt drops when the unit loses RTK FIX. Wait for the fix to return, then rock the pole again.` };
    return { level: 'warn', title: `Tilt started and then dropped ${times}`, detail: `${after} Tilt drops when the unit loses RTK FIX. Wait for the fix to return, then rock the pole again. If it drops while the fix holds, send us the report.` };
  }
  if (s.maxTilt === 4) {
    return { level: 'warn', title: 'Tilt got through the first step and stopped there', detail: 'The unit gave its first beep but tilt never switched on. Rock the pole again, turn it a quarter turn, and keep rocking until the longer beep. If it stays at this step, send us the report.' };
  }
  // The sensor stayed at "ready" for the whole test.
  if (stopped && s.seconds < minFixSeconds) {
    return { level: 'info', title: 'The test was finished before it could show anything', detail: 'Run it again and give the unit time to reach RTK FIX before rocking the pole.' };
  }
  if (!s.fixKnown) {
    return { level: 'warn', title: 'Tilt did not start, and the fix state could not be read', detail: 'The unit did not report its position state during the test, so the page cannot tell whether it had RTK FIX. Tilt only starts with RTK FIX. Check for RTK FIX in your survey app and run the test again.' };
  }
  if (s.rtkFixSeconds === 0) {
    return { level: 'warn', title: 'No RTK FIX during the test', detail: `Tilt cannot start without RTK FIX. The best state was ${s.bestFix || 'not reported'}. Get corrections working first, then run the test again.` };
  }
  if (s.readyInFixSeconds < minFixSeconds) {
    return { level: 'info', title: 'Not enough time in RTK FIX to judge', detail: `RTK FIX lasted only ${fmtSpan(s.rtkFixSeconds)}. Tilt needs a steady RTK FIX while the pole is rocked. Run the test again once the fix holds.` };
  }
  return { level: 'bad', title: 'Tilt did not start', detail: `The tilt sensor was ready and the unit had RTK FIX for ${fmtSpan(s.rtkFixSeconds)}, but rocking the pole never started tilt. Send us the report.` };
}
