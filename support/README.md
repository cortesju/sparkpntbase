# SparkPNT Device Support

A static web page that talks to SparkPNT and SparkFun RTK units from the browser, over USB or Bluetooth. It reads the unit's state, points out problems, lists the settings somebody changed, gives a friendly way into the configuration menus, and writes a support report.

Live at https://sparkpntbase.com/support/. Try it without a unit: add `?sim=tx2`, `?sim=fpx` or `?sim=torch` to the address.

No build step, no server code. USB needs Chrome or Edge on a computer (Web Serial). Bluetooth also works in Chrome on Android (Web Bluetooth). Safari, Firefox, iPhone and iPad are not supported.

## What it does

| Tab | What happens |
| --- | --- |
| Check | Opens the unit's serial menu, reads system status, the GNSS receiver, the firmware menu and about 35 settings over the `$SP` command line, watches the live position for 8 seconds, then lists findings with plain-language advice. Also holds the Battery Test and, on tilt units, the Tilt Test. |
| Changed Settings | Every setting that differs from the model's factory values, with a plain name and what it does. |
| Console | The unit's own menu with buttons for the common moves (main menu, system status, rover/base, Bluetooth on, restart, factory reset) and a line to type anything. |
| Report | A text report with identity, versions, status, changed settings, the findings, test results and the console log. Download, copy, or open a prefilled email. Passwords and keys are blanked. |
| Firmware | Installed versus latest versions from the SparkFun firmware list. Main (ESP32) firmware can be written over USB with esptool-js. Receiver, LoRa and tilt firmware go through the unit's own WiFi update. |

## Files

```
index.html        page
css/style.css     SparkPNT look (Archivo + Roboto, red pill buttons)
js/config.js      support email, firmware list URLs, CDN links
js/link.js        Web Serial link
js/ble.js         Web Bluetooth link ($SP command channel + NMEA from the data channel)
js/settings.js    Changed Settings: factory lists per model, plain names, defaults
js/battery.js     Battery Test: sampling, summary and verdict
js/tilt.js        Tilt: what the tilt state means, the outdoor Tilt Test and its verdict
js/receiver.js    menu driving, $SP commands, parsers
js/checks.js      diagnostic rules
js/firmware.js    firmware list, version compare, esptool-js flash
js/report.js      report text, download, mailto, share
js/sim.js         simulated units (?sim=tx2, ?sim=fpx, ?sim=torch; add &via=ble for the Bluetooth path)
js/app.js         page wiring
assets/           logo
```

## Run locally

Any static server works. From this folder, for example:

```bash
python -m http.server 8110
```

Then open `http://localhost:8110/`. Web Serial needs `localhost` or HTTPS.

## Publish on GitHub Pages

1. Create a repository (for example `sparkpnt/device-support`) and push the contents of this folder to `main`.
2. Settings, Pages, Source: Deploy from a branch, `main` / root.
3. The page is live at `https://<org>.github.io/device-support/`. Pages serves HTTPS, which Web Serial requires.

Before publishing, confirm `supportEmail` in `js/config.js`.

## How the unit is driven

- Any character on the USB console (115200 baud) opens the main menu. When the unit streams NMEA on USB, `+++` opens it instead; the page tries both.
- `s`, `1` and `f` open the System, GNSS Receiver and Firmware menus; `x` goes back. Every menu ends with `x) Exit`, which the page uses to know the print is complete.
- `+` enters command mode. Commands are NMEA framed (`$SPGET,name*CS`). `exit` leaves it.
- `$SPGET,changedSettings` returns identity rows and every non-default setting (firmware since September 2026).
- With the menu closed the unit prints `Rover Accuracy (m): 0.014, SIV: 27 GNSS State: RTK Fix` every 2 seconds, which gives the live fix.

## Changed Settings

The unit lists every setting that differs from the firmware's defaults for its receiver type.
That list still includes the unit's identity, two values the firmware rewrites on first start
(`clearBtPairings`, `profileName`), and a few values a model sets for itself while starting. `js/settings.js`
sorts the list so the Changed Settings tab and the report show only what somebody changed. The
rest stays visible under "Factory Values The Unit Also Lists".

`MODEL_FACTORY` holds the per-model values. A row counts as factory only when its value matches.
To add a model: factory reset a unit, run the check, and copy every row the tab still shows into
the model's entry. The FPM-T entry was read right after a factory reset. The FPX-T and Torch
entries come from two units each and are not yet confirmed on a factory-reset unit. Models without an entry show the firmware's list as it is, and the tab
says so.

## Battery Test

The unit reports its battery level, voltage and charge rate (`batteryLevelPercent`,
`batteryVoltage`, `batteryChargingPercentPerHour`). The rate is positive while current flows into
the battery. The test on the Check tab reads all three every five seconds.

Over Bluetooth it has two steps: 90 seconds on battery alone, then 180 seconds with the charger
the customer picked. Over USB the cable to the computer is the power source, so there is one
180 second step. The fuel gauge averages the current over about a minute, so the verdict uses the
last third of a step. Each run goes into the findings and into the report with every reading.

Measured on an FPM-T (October 2026 build): a computer USB port charges at about 9% per hour.
Not visible to the page: battery health, cycle count, temperature, the charger chip's fault code
and the voltage agreed with a USB-C charger. The firmware does not expose them.

## Tilt

Units with a tilt sensor (names ending in -T, and the Torch) report a tilt state number through
`$SPGET,tiltState`:

| State | Meaning |
|---|---|
| 0 | No tilt sensor on record. The unit looks for the sensor once and saves the answer. |
| 1 | Off: `enableTiltCompensation` is off, or the sensor did not answer its setup at start. |
| 3 | Ready: set up, waiting for RTK FIX and for the pole to be rocked. |
| 4 | First step done (one beep). |
| 5 | Correcting: tilt is on (a longer beep, then a short beep every 10 seconds). |

The check turns that number into a finding. States 0 and 1 settle the question indoors.

The Tilt Test on the Check tab is for state 3 and up, and runs outdoors. It first waits for RTK FIX
(up to ten minutes, and says so when no corrections reach the unit), then watches for up to five
minutes, and once tilt is on it keeps watching for 60 seconds and notes the fix state at every
drop. Over the cable the unit cannot sit on a pole, so the person rocks it by hand, and its
screen shows Serial Config while the test runs.
Over Bluetooth both come once a second: the tilt state from the command channel, the fix state
from GGA. Over USB the tilt state comes from command mode once a second, and the fix state from
the status line the unit prints only while its menu is closed, so the page leaves the menu for a
moment every 15 seconds to read it. The verdict says which step was reached: no RTK FIX, RTK FIX
but no first step, first step only, tilt on, or tilt on and dropped. The run goes into the
findings and the report with every change of state and a timeline bar. The top card shows the
tilt state too: asked again every five seconds over Bluetooth, from the last check or test over
the cable. A "did not start" reading taken over the cable needs a power cycle and a second
check, because connecting the cable restarts the unit and that restart can trip the sensor.

Try the outcomes on the simulated FPX-T with `?sim=fpx&tilt=works`, `stuck`, `nofix`, `half`,
`drops`, `nocorr`, `missing`, `off` or `failed` (add `&via=ble` for the Bluetooth path).

Not visible to the page: the tilt sensor's own status word and its debug prints. The firmware
does not expose those settings to the command line.

## Bluetooth path

Connect Over Bluetooth uses Web Bluetooth (Chrome and Edge on Windows, macOS, Linux, ChromeOS and Android; not iOS, not Safari). No driver is involved. The unit's command service (UUID 7e400001-...) takes `$SP` sentences ending in CR LF and answers on its notify characteristic; the data service (6e400001-...) streams NMEA, from which the page takes GGA (fix quality, satellites) and GST (horizontal accuracy). There is no text menu over Bluetooth, so the Console tab only takes `$SP` commands there, the main firmware cannot be written over USB from that link, and the System menu items (uptime, resets, NTRIP state, microSD, parser counts) are not read. The unit holds off its own GNSS reconfiguration for 60 seconds after the last Bluetooth command, so the page disconnects as soon as the person is done. A restart (reboot, factory reset, WiFi update) drops the link; the page reconnects to the same unit by itself.

## Hardware facts the page depends on

- **Opening the port restarts the unit.** The CH342 bridge's DTR and RTS lines drive the ESP32 reset and boot pins. Chrome asserts both on open, which holds the unit in reset until the page releases them (`setSignals` right after `open`). The unit then boots; a Torch needs about 16 seconds, so the page keeps knocking for up to 45 seconds. Terminal programs that assert DTR/RTS show a silent unit for the same reason.
- **The firmware clears its input buffer before every line read**, so anything sent within a few milliseconds of its last print is lost. Every send waits 150 ms after the last received line.
- **A Torch hands the console to its LoRa radio** `loraSerialInteractionTimeout` seconds (default 30) after the radio starts or after the main menu was last left (measured: exit at 22.4 s with a 20 s value, console gone at 43.5 s). The page raises the setting to 600 right after the first menu opens and restores it on Disconnect by leaving the menu, reopening, writing the old value and leaving again (the second exit writes flash and restarts the clock). Writing the old value without leaving first drops the console within a second. Unplugging the cable also restores the console.
- **`csvUrl` is never read over the CLI**: the firmware's 200 byte reply buffer overflows on it and garbles the following replies.
- Verified on 22 Oct 2026 against a SparkPNT RTK Torch on firmware v3.4 (UM980 build 17548, LoRa 3.0.1, IMU 11.4.1): full check, console keys, mode switch.

## Firmware update over USB

Not yet run to the end on a real unit. Treat it as untested.

The page downloads the release listed first in `RTK-Everywhere-Variants.csv` from the SparkFun binaries repository, verifies size and CRC32, then writes `boot_app0.bin` at `0xE000` and the app at `0x10000` at 115200 baud (the CH342 bridge does not take 921600). The bootloader and partition table already on the unit are kept. The SparkFun uploader GUI remains the fallback for a unit that does not boot.
