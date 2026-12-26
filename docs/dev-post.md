---
title: "AIRLOCK: a door that checks your PIN, then checks whether you're settled"
published: false
cover_image: https://raw.githubusercontent.com/numbpill3d/airlock/main/docs/cover.png
tags: devchallenge, presagechallenge
---

*This is a submission for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09)*

## What I Built

A PIN proves you know a number. It says nothing about whether you just sprinted up the stairs to a high-voltage room.

AIRLOCK is an access gate simulator with a second step. You enter your PIN, agree to the camera, and sit still for under a minute while SmartSpectra reads your breathing and Airlock estimates your pulse from the same video. If both are near **your own** resting baseline, the door opens. If not, the door goes to **DEFER**: you wait in the vestibule with a breathing pacer, and it opens by itself when you settle.

It is meant for places where a short pause is cheap and rushing is not: a server room, a lab, a workshop, or a meeting you'd rather not walk into wound up.

## Demo

<!-- TODO: embed the video here. It must show the live signal, not --sim. -->

## Code

{% github numbpill3d/airlock %}

https://github.com/numbpill3d/airlock

It needs Node.js 20+, a webcam and a free SmartSpectra key. `npm install`, then `npm start`. You choose your own PIN on first run, so there are no test credentials. `npm run sim` lets you click through every state without a camera, with a permanent SIMULATED INPUT banner.

## How It Responds to Human Signals

| Signal | What it does |
| --- | --- |
| Breathing rate (SmartSpectra) | Above your baseline range: DEFER |
| Chest waveform (SmartSpectra) | Drawn live, and used to measure how uneven your breaths are |
| Pulse (Airlock's own estimate) | Above your baseline range: DEFER |
| Talking (SmartSpectra, optional) | Pauses the decision, since talking spoils breathing readings |
| Validation status (SmartSpectra) | Live framing and lighting hints, and a one-person rule |

**Where the pulse comes from.** SmartSpectra can measure pulse too, but that part of the SDK downloaded about 185 MB each session, and my connection kept dropping it. So by default Airlock asks the SDK for breathing only, and estimates pulse itself from tiny skin colour changes in the frames the SDK returns, using the published POS method (Wang et al., 2017). It is experimental and it is not a SmartSpectra metric. If the signal isn't clear it shows no number, and after 45 seconds breathing alone decides. In my own first tests, in a dim room, it mostly showed no number, so good light on your face matters. On fast internet, `--sdk-pulse` switches to SmartSpectra's own pulse.

**No Electron.** The Node SDK runs headless and opens the camera itself, so one small Node process owns the camera, the PIN and the door. The panel is a plain web page on localhost that shows state and sends requests. It cannot open the door.

**You are compared with yourself.** Setup records a resting baseline. There is no "normal" number in the code that everyone has to match.

**It respects the warm-up.** Breathing rate is a 30 second average, so Airlock waits for it. A verdict has to hold for 5 seconds, and leaving DEFER takes a calmer reading than entering it, so the door doesn't flap.

**You can't borrow someone's calm.** If a second face appears, or the seat is empty for 2 seconds, the measurement is thrown away and starts over.

**A bad picture is never your fault.** Poor light or framing gives NO READING, which is a separate state from DEFER.

**The screen stays steady.** The docs warn that flickering light can cause wrong readings with high confidence, and this screen lights your face. So nothing large flashes while it measures, however tempting that was for a 90s security panel.

## Consent and Data Handling

- **Consent:** the camera starts only when you press "I agree", at every entry. It stops when the check ends, you leave, or the page closes. If you'd rather not use it, enter your PIN again to override.
- **Processing:** video is measured on your computer and never saved. A small greyscale preview stays in memory while the camera is on.
- **Network:** the SDK contacts Presage to check the API key, load models and count usage. SDK telemetry is switched off with `enableTelemetry: false`.
- **Storage:** on your computer only: a salted PIN hash, up to three baseline numbers, settings, and a log of outcomes and reasons. The log never contains your pulse or breathing numbers.
- **Retention and deletion:** it stays until you press "Delete everything", which removes all of it.
- **Sharing and AI:** the app shares nothing and uses no AI service.

**About signal mode.** This is an opt-in demo of a lone-worker alert. If pulse and breathing are both out of range, the panel shows SIGNAL. It is off by default, shows a banner whenever it is on, is always visible to the person at the door, and sends nothing. A hidden version would be covert monitoring, so I didn't build one.

**What it does not claim.** Airlock is not a medical device or a safety system. A raised pulse might be stairs, coffee or nerves, and it doesn't guess which. The unevenness and default pulse numbers are my own experimental calculations, not SDK metrics.

*I built this with help from Claude Code.*
