# Screen sharing

Status: logic unit-tested with **fake** browser objects. **Real capture, real video and real devices: NOT RUN.**

## What it is
`Share screen` shows this device's screen on another device **on the same network**. It uses Local mode: the two devices exchange a code (or QR) once, with no STUN, no relay and no server, then video goes directly between them as a WebRTC media track. Nothing is uploaded or recorded by FlashDrop. Files are never sent over this connection.

## Safety properties
- Capture starts only from your click on "Choose what to share" and goes through the browser's own picker; you choose the screen, window or tab.
- The page shows "Sharing…" with a **Stop sharing** button, sets the tab title to "● Sharing your screen", and the browser shows its own indicator and Stop control. Ending it in either place stops every captured track.
- Audio is not captured.
- No background capture: leaving the page (navigation or `pagehide`) stops sharing. If the page is left, or Stop is pressed, **while the browser's picker is still open**, the capture that completes afterwards is released at once and never goes live (fixed in the latest review).
- Closing the page, a lost connection, or the viewer disconnecting all stop the share.
- If the connection cannot be created, the capture is released again (tested).

## Quality
Presets (sharp text 15 fps, balanced 30 fps, smooth motion, low bandwidth) set `maxBitrate`, `maxFramerate`, `scaleResolutionDownBy` and the track `contentHint` through `RTCRtpSender.setParameters`. Live bitrate, fps, resolution and the browser's stated limitation reason are shown from `getStats()` where the browser exposes them.

## Remote control: not offered
A web page cannot inject mouse or keyboard events into the operating system, and FlashDrop does not pretend otherwise. Sharing is **view only**. Remote control would need a separately installed, explicitly approved native companion, which does not exist in this repository and is not claimed.

## Limits
- Same network only (Local mode). Different networks need STUN or a relay, which this mode never uses.
- Phone browsers generally cannot capture their own screen; the app detects this at runtime. Phones can watch.
- Needs HTTPS (GitHub Pages provides it) and a browser with `getDisplayMedia`.
- Sharing and large file transfers compete for the same network.
- Control messages share the video connection's data channel; the code exchange is manual (paste or scan the offer, paste the reply).

## Test evidence
- Unit tests with fake capture objects (`tests/unit/screenshare.test.ts`, `hardening.test.ts`): state machine, stop-during-picker race, parsing.
- Playwright spec `tests/e2e/share.spec.ts` (Chromium auto-accepts tab capture; **written, not run**): start only after click, sharing indicator, Stop ends tracks on both sides, browser-ended capture, viewer closing, navigation, permission denied, unsupported browser.
- No physical-screen or Android test.

## Hardware checklist (NOT RUN)
Windows Chrome/Edge sharing to Android Chrome on one Wi-Fi: picker appears only after the click; denial leaves nothing captured; the browser's Stop sharing ends the share on both sides; closing the viewer stops the sender; stats update; quality presets change the bitrate.

## Security update (2026-12-11)
Video uses WebRTC DTLS-SRTP, not the Noise layer. Tracks are now disabled (blank frames) until the Noise handshake verifies the viewer. Not browser-tested.
