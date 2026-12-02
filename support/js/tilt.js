// Tilt: does tilt compensation start on this unit?
//
// The unit reports a tilt state number:
//   0  no tilt sensor on record
//   1  off: Tilt Compensation is turned off, or the sensor did not answer its setup
//   3  ready: the sensor is set up and waits for RTK FIX and for the unit to be rocked
//   4  first step done (one beep)
//   5  correcting: tilt is on (a longer beep, then a short beep every 10 seconds)
// The unit only moves past 3 outdoors, with RTK FIX, while it is rocked. So one reading
// indoors says whether the sensor works at all, and a watch outdoors says where it stops.

import { sleep } from './receiver.js?v=1796247051';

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
    usb: snap?.via === 'usb',
  };
}

// A fresh reading, straight from the unit.
export async function readTilt(rx, base = false) {
  return {
    state: num(await rx.get('tiltState')),
    enabled: bool(await rx.get('enableTiltCompensation')),
    antennaHeight: num(await rx.get('antennaHeight')),
    base,
    usb: !rx.direct,
  };
}

// The newest tilt state the page knows for a snapshot: the end of the last test, or the check.
export function lastTiltState(snap) {
  const run = (snap?.tiltTests || []).slice(-1)[0];
  if (run?.summary?.answered) return run.summary.endTilt;
  if (run?.pre && run.pre.state !== null) return run.pre.state;
  return num(snap?.cli?.tiltState);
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
    // Connecting the cable restarts the unit's processor, and the sensor setup can fail right
    // after that restart on a unit that starts fine from its power button.
    const detail = r.usb
      ? 'The unit knows it has a tilt sensor but could not set it up when it started. Connecting the cable restarts the unit, and that restart can trip the sensor. Turn the unit off and on with its power button, connect again and run the check once more. If it reads the same, send us the report.'
      : 'The unit knows it has a tilt sensor but could not set it up when it started. Turn the unit off and on with its power button and run the check again. If it reads the same, send us the report.';
    return { level: 'bad', stops: true, title: 'The tilt sensor did not start', detail };
  }
  const short = r.antennaHeight !== null && r.antennaHeight < 500 ? ` The antenna height on the unit is ${r.antennaHeight} mm, which is short for a pole. Tilt uses that height to find the tip.` : '';
  if (r.state === 3) {
    return { level: 'ok', stops: false, title: 'The tilt sensor is ready', detail: `Tilt starts outdoors: after RTK FIX, rock the unit until it beeps. The Tilt Test below watches it happen.${short}` };
  }
  if (r.state === 4) {
    return { level: 'info', stops: false, title: 'Tilt is half started', detail: `The first step is done. Keep rocking the unit until the longer beep.${short}` };
  }
  if (r.state === 5) {
    return { level: 'ok', stops: false, title: 'Tilt is on', detail: `The unit is correcting for its tilt right now.${short}` };
  }
  return null;
}

// Watches the unit. Returns samples { t, tilt, fix, siv }.
//
// The test has two parts. First it waits for RTK FIX, for up to fixWaitSeconds, without
// counting that time against the person. From the first RTK FIX it watches for maxSeconds, and
// once tilt comes on it keeps watching for holdSeconds to see whether tilt stays on.
//
// Over Bluetooth the tilt state comes from the command channel and the fix state from the
// position sentences, both once a second. Over USB the tilt state comes from command mode, and
// the fix state from the status line the unit prints only while its menu is closed, so the
// page steps out of the menu for a moment every `fixEvery` seconds to read it.
//
// onSample(sample, info, samples): info = { waiting, waited, since, left, holdLeft }, in seconds.
export async function watchTilt(rx, { ble, fixWaitSeconds, maxSeconds, holdSeconds, fixEvery = 15, samples = [], onSample = () => {}, shouldStop = () => false }) {
  const start = Date.now();
  let fix = null;
  let siv = null;
  let lastFixRead = 0;
  let fixAt = null;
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
    let tilt = num(await rx.get('tiltState'));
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
    // Tilt past "ready" proves the unit had RTK FIX, even when the fix reading lags.
    if (fixAt === null && (fix === 'RTK FIX' || tilt === 4 || tilt === 5)) fixAt = s.t;
    if (tilt === 5) { if (onSince === null) onSince = s.t; } else if (tilt !== null) onSince = null;
    const waited = (s.t - start) / 1000;
    const since = fixAt === null ? 0 : (s.t - fixAt) / 1000;
    const held = onSince === null ? 0 : (s.t - onSince) / 1000;
    onSample(s, {
      waiting: fixAt === null, waited, since,
      left: fixAt === null ? fixWaitSeconds - waited : maxSeconds - since,
      holdLeft: onSince === null ? null : Math.max(0, holdSeconds - held),
    }, samples);
    if (shouldStop()) break;
    if (fixAt === null && waited >= fixWaitSeconds) break;
    if (onSince !== null) { if (held >= holdSeconds) break; } else if (fixAt !== null && since >= maxSeconds) break;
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
  const dropList = [];
  let rtkFixSeconds = 0;
  let readyInFix = 0;
  let onSeconds = 0;
  let maxTilt = 0;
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
      // a drop, with the fix state the unit had at that moment
      if (prevTilt === 5 && s.tilt !== 5) dropList.push({ at, fix: s.fix || null });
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
    drops: dropList.length,
    dropList,
    firstFixAt, firstRockedAt, firstOnAt,
    bestFix,
    changes,
  };
}

// Why tilt dropped, from the fix state at each drop.
function dropReason(s) {
  const withFix = s.dropList.filter((d) => d.fix === 'RTK FIX').length;
  const lostFix = s.dropList.filter((d) => d.fix && d.fix !== 'RTK FIX');
  if (withFix) return { held: true, text: `The unit still had RTK FIX at ${withFix === 1 ? 'a drop' : `${withFix} of the drops`}, so a lost fix does not explain it.` };
  if (lostFix.length) return { held: false, text: `The unit had lost RTK FIX at that moment (${lostFix[0].fix}). Tilt drops with the fix and comes back after it.` };
  return { held: false, text: 'The fix state at that moment could not be read.' };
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
    const why = dropReason(s);
    if (why.held) return { level: 'warn', title: `Tilt started and dropped ${times} while the unit had RTK FIX`, detail: `${after} ${why.text} Send us the report.` };
    if (s.endTilt === 5) return { level: 'info', title: `Tilt started, dropped ${times}, and came back`, detail: `${after} ${why.text}` };
    return { level: 'warn', title: `Tilt started and then dropped ${times}`, detail: `${after} ${why.text} Wait for RTK FIX to return, then rock the unit again.` };
  }
  if (s.maxTilt === 4) {
    return { level: 'warn', title: 'Tilt got through the first step and stopped there', detail: 'The unit gave its first beep but tilt never switched on. Rock it again, turn it a quarter turn, and keep rocking until the longer beep. If it stays at this step, send us the report.' };
  }
  // The sensor stayed at "ready" for the whole test.
  if (!s.fixKnown) {
    return { level: 'warn', title: 'Tilt did not start, and the fix state could not be read', detail: 'The unit did not report its position state during the test, so the page cannot tell whether it had RTK FIX. Tilt only starts with RTK FIX. Check for RTK FIX in your survey app and run the test again.' };
  }
  if (s.rtkFixSeconds === 0) {
    const none = !s.bestFix || FIX_RANK.indexOf(s.bestFix) < FIX_RANK.indexOf('RTK FLOAT');
    return {
      level: 'warn',
      title: 'The unit never reached RTK FIX',
      detail: none
        ? `Tilt cannot start without RTK FIX, and no corrections reached the unit: the best state was ${s.bestFix || 'not reported'}. Start NTRIP in your survey app or check the base radio, then run the test again.`
        : 'Tilt cannot start without RTK FIX, and the unit got only as far as RTK FLOAT. Check that corrections keep reaching it (survey app connected and NTRIP running, or the base radio on), give it open sky, then run the test again.',
    };
  }
  if (stopped && s.readyInFixSeconds < minFixSeconds) {
    return { level: 'info', title: 'The test was finished before it could show anything', detail: `The unit had RTK FIX for only ${fmtSpan(s.rtkFixSeconds)}. Run it again and rock the unit for longer once the page shows RTK FIX.` };
  }
  if (s.readyInFixSeconds < minFixSeconds) {
    return { level: 'info', title: 'Not enough time in RTK FIX to judge', detail: `RTK FIX lasted only ${fmtSpan(s.rtkFixSeconds)}. Tilt needs a steady RTK FIX while the unit is rocked. Run the test again once the fix holds.` };
  }
  return { level: 'bad', title: 'Tilt did not start', detail: `The tilt sensor was ready and the unit had RTK FIX for ${fmtSpan(s.rtkFixSeconds)}, but rocking it never started tilt. Send us the report.` };
}

// ---- A picture of the test: what the position and the tilt sensor did over time ----------

const FIX_COLOR = { 'RTK FIX': '#4D7C0F', 'RTK FLOAT': '#D97706' };
const TILT_COLOR = { 3: '#A3A3A3', 4: '#D97706', 5: '#4D7C0F' };

function segments(changes, total, key) {
  const out = [];
  for (let i = 0; i < changes.length; i++) {
    const end = i + 1 < changes.length ? changes[i + 1].at : total;
    const v = changes[i][key];
    const last = out[out.length - 1];
    if (last && last.v === v) last.end = end;
    else out.push({ v, start: changes[i].at, end });
  }
  return out.filter((g) => g.end > g.start);
}

// Self-contained HTML (inline styles), so the page and the downloaded report draw it the same.
export function tiltTimeline(run) {
  const s = run?.summary;
  if (!s?.answered || !s.changes.length || s.seconds < 2) return '';
  const total = Math.max(s.seconds, 1);
  const bar = (key, color, word) => segments(s.changes, total, key).map((g) => {
    const w = ((g.end - g.start) / total) * 100;
    return `<span title="${word(g.v)}, ${fmtSpan(g.end - g.start)}" style="display:block;width:${w.toFixed(2)}%;background:${color(g.v)};height:14px"></span>`;
  }).join('');
  const row = (name, inner) => `<div style="display:flex;align-items:center;gap:10px;margin:4px 0"><span style="width:64px;font:500 10px Roboto,Arial,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#737373">${name}</span><span style="flex:1;display:flex;border-radius:7px;overflow:hidden;background:#E5E5E5">${inner}</span></div>`;
  const key = (color, text) => `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:14px"><span style="width:10px;height:10px;border-radius:2px;background:${color}"></span>${text}</span>`;
  return '<div style="margin:10px 0 4px;max-width:640px">'
    + row('Position', bar('fix', (v) => FIX_COLOR[v] || (v ? '#A3A3A3' : '#E5E5E5'), (v) => v || 'Not Reported'))
    + row('Tilt', bar('tilt', (v) => TILT_COLOR[v] || '#BE123C', (v) => tiltWord(v)))
    + `<div style="display:flex;justify-content:space-between;margin-left:74px;font:12px Roboto,Arial,sans-serif;color:#737373"><span>Start</span><span>${fmtSpan(total)}</span></div>`
    + `<div style="margin:6px 0 0 74px;font:12px Roboto,Arial,sans-serif;color:#525252">${key('#4D7C0F', 'RTK FIX, Tilt On')}${key('#D97706', 'RTK FLOAT, First Step')}${key('#A3A3A3', 'Other Fix, Tilt Ready')}</div>`
    + '</div>';
}
