# Pairing: one QR scan, automatic return signaling

## What the user does

**Sender (laptop):** choose files → *Create QR code* → wait.
**Receiver (phone):** *Receive* → *Scan sender QR* (once) → see sender, file names, sizes, total and time left → **Accept** or **Reject**.
Everything after Accept is automatic. The sender never scans anything and never opens a camera.

## Why a server is needed

A QR code can only carry information one way (sender → receiver). The receiver's WebRTC *answer* has to get back to the sender somehow. The previous version used a second QR code. This version uses a tiny signaling service ([worker/](worker/README.md)) that passes connection metadata between the two devices. It never carries file contents.

## Sequence

```
Sender                          Signaling Worker                       Receiver
POST /v1/sessions ───────────────▶ create session (id, tokens)
open WebSocket, auth(senderToken)
create offer (ICE not started), read DTLS fingerprint
show QR  #/join/<id>.<joinToken>.<fingerprint>
                                                                  scan QR once, validate link
                                   ◀──────────── auth(joinToken)  (token is now spent)
◀── peer joined
request TURN credentials (only if configured)
start ICE, send manifest + offer ─▶ relay ───────────────────────▶ show names/sizes/total/expiry
                                                                  Accept / Reject
                                                                  Reject ─▶ sender told, session deleted
                                                                  Accept: verify offer fingerprint == QR pin
                                                                  create answer, start ICE
◀──────────────── accept, answer, ICE (trickle, both directions) ──────────────▶
data channel opens ── sender announces files; receiver checks they equal what was approved ──▶ transfer
SHA-256 per file; sender shows "Delivered" only after the receiver confirms
```

## The QR code

`https://<app>/FlashDrop/#/join/<sessionId 43 chars>.<joinToken 22 chars>.<fingerprint 43 chars>` (about 170 characters; a low-density QR that scans easily). It is a normal link to this app, so the in-app scanner **and** a phone's built-in camera app both work. It contains no file names, no SDP and no file data. The token is removed from the address bar immediately after opening.

- **sessionId**: 256-bit, issued by the Worker.
- **joinToken**: 128-bit, single use. The first receiver to present it claims the session.
- **fingerprint**: SHA-256 of the sender's DTLS certificate. The receiver refuses any offer whose certificate differs, so the signaling server cannot impersonate the sender.

## Consent

Nothing is sent before Accept: before Accept the receiver has not created a connection or sent an answer (asserted in tests). After the data channel opens, the sender's file announcement must equal the manifest the user approved (count, total, names, sizes) or the receiver rejects it.

## Failure handling (all bounded; no infinite waits)

| Situation | Behaviour |
|---|---|
| QR not scanned | Expires after 5 minutes (server clock), sender sees a clear message |
| Receiver scans but never decides | Expires 10 minutes after joining |
| QR scanned twice | Second device: "already been scanned" |
| Reject | Sender notified, session deleted, QR dead |
| Signaling socket drops | Auto-reconnect (3 tries); everything already sent is replayed; duplicates ignored |
| Peer leaves before connecting | Reported after 10 s grace |
| Sender/receiver cancels | Other side told immediately |
| No route between networks | 45 s timeout with an explanation (and relay hint) |
| Service unreachable / daily limit / rate limit | Distinct, plain-language messages |
| Connection lost mid-transfer | One ICE restart attempt if signaling is still open; otherwise honest failure |

Expiry countdowns use the server's remaining-time value measured on each device's own monotonic clock, so wrong device clocks cannot cause premature expiry (the old clock-skew problem).
