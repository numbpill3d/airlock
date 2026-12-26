# AIRLOCK

A door that checks your PIN, then checks whether you are settled.

Airlock is a physical access gate simulator. After the PIN, it asks to use the
camera. The
[Presage SmartSpectra SDK](https://presagetech.com/docs/smartspectra-sdk/nodejs)
reads your breathing, and Airlock estimates your pulse from the same video. If both are near your own resting baseline, the door opens. If not, you wait in
the vestibule with a breathing pacer, and the door opens by itself once you
settle.

![The DEFER screen, running on simulated input](docs/defer-simulated.png)

*Screenshot uses `--sim`, which is why it says SIMULATED INPUT.*

## Run it

You need Node.js 20 or newer, a webcam, and a free
[SmartSpectra API key](https://physiology.presagetech.com/auth/register).
Works on Linux x64/arm64 (glibc 2.35+), Windows x64 and Apple Silicon Macs.

```sh
npm install      # about 360 MB: the SDK ships its runtime for every platform
npm start        # opens http://127.0.0.1:8750
```

The panel walks you through the key, a PIN you choose, and a 45 second resting
baseline. There is no account and no default PIN. To skip typing the key, copy
`.env.example` to `.env` and fill it in.

| Command | Does |
| --- | --- |
| `npm run sim` | Made-up signals. No camera, no key, nothing saved. |
| `npm run cameras` | Lists cameras. Pick one under Settings in the panel. |
| `npm test` | Runs the tests. |
| `npm start -- --on-door ./relay.sh` | Runs your script with `open` or `close`, for a relay or lock. |
| `npm run pulse-check` | Camera on for 60 s. Compare the pulse with one you count yourself. |
| `npm start -- --sdk-pulse` | Uses SmartSpectra's own pulse. It downloaded about 185 MB per session when I measured it, so it needs fast internet. Redo your baseline if you switch. |

**For a good reading:** light your face from the front, keep your face and chest
in view, sit still, don't talk, and avoid all-dark or striped clothing.

## How it decides

| State | When | Door |
| --- | --- | --- |
| GRANTED | Pulse and breathing inside your range for 5 s. With no clear pulse after 45 s, breathing alone decides, and the log says so | Opens for 10 s |
| DEFER | Either one above your range for 5 s | Shut until you settle for 8 s |
| SIGNAL | Both above your range, and you turned signal mode on | Shut until you clear it |
| NO READING | No steady reading in 90 s, or a camera or network fault | Shut |

- **Your range** is your own baseline plus 15 bpm, 6 breaths a minute, and a
  limit on how uneven your breathing is. Change them in `GATE_DEFAULTS` in
  [`src/gate.js`](src/gate.js).
- **Leaving DEFER is stricter than entering it**, so the door does not flap.
- **A bad picture never counts against you.** That is NO READING, not DEFER.
- **One person at a time.** A second face, or an empty chair for 2 seconds,
  throws the measurement away and starts again.
- **You can always override** by entering the PIN again. It is logged.

## How it uses SmartSpectra

Everything SDK-related is in [`src/sensor.js`](src/sensor.js). The SDK runs
headless in one Node process and opens the camera itself. There is no Electron.

| From the SDK | Used for |
| --- | --- |
| Breathing rate | Compared with your baseline |
| Chest breathing waveform | Live trace, and breath-to-breath unevenness |
| Talking (`--talking`) | Pauses the decision, because talking spoils breathing readings. Off by default: it needs a second model download. |
| Validation status | Live hints, single-person rule, NO READING |
| Processed video frames | Preview, and Airlock's own pulse estimate |
| Pulse, HRV, relative pressure waveform (`--sdk-pulse`) | Replaces Airlock's pulse estimate. HRV and waveform are shown only. |

**The pulse is not a SmartSpectra metric by default.** Airlock estimates it from tiny
changes in skin colour with the POS method
([Wang et al., 2017](https://doi.org/10.1109/TBME.2016.2609282)), in
[`src/pulse.js`](src/pulse.js). It gives no number when the signal is weak or
unsteady. It is experimental, and movement or poor light will defeat it.

Unevenness is Airlock's own calculation, not an SDK metric: the spread of the
time between breaths ([`src/signals.js`](src/signals.js)). It is experimental
and has not been validated.

```
camera -> SmartSpectra SDK -> signals.js -> gate.js -> door
          (all in the controller process)     |
browser panel  <---- state ----  server.js ---+
               ---- requests -->
```

The browser panel cannot open the door. It sends requests, and the controller
decides.

## Consent and data

- The camera starts only after you press **I AGREE**, every time. It stops when
  the check ends, you leave, or the panel page closes.
- Video is processed on your computer and never saved. A small greyscale preview
  is held in memory while the camera is on.
- The SDK contacts Presage to check the API key, load models and count usage.
  SDK telemetry is turned off (`enableTelemetry: false`).
- Saved in `~/.local/share/airlock`, readable only by you: a salted PIN hash,
  three baseline numbers, settings, and a log of outcomes. The log never holds a
  pulse or breathing number. The API key is never written there.
- **Settings > Delete everything** removes all of it, after your PIN. Forgot the PIN?
  Delete that folder. Nothing expires on its own.
- No AI service is used.

**Signal mode** is a demo for people who choose it, such as lone workers. It is
off by default, shows a banner the whole time it is on, always shows its state to
the person at the door, and sends nothing to anyone.

## Limits

This is a prototype, not a safety system or a medical device. SmartSpectra
readings are for general wellness and information only. A raised pulse can mean
stairs, coffee, illness, medication or nerves, and Airlock does not guess which.
It does not recognise faces, so it cannot tell who is holding the PIN. The log's
hash chain shows a careless edit, not a determined one. Don't make anyone's access
depend on it.

## License

MIT for this code. The SmartSpectra SDK has its own licence. The font is
[Departure Mono](https://departuremono.com), under the SIL Open Font License
(`public/FONT-LICENSE.txt`).
