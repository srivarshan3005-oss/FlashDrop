# Progress and handoff

Always `git fetch`, read `git log` and this file before continuing.

## Current state (branch `feature/one-scan-signaling`)

Implemented and verified by automated tests (see [TEST-REPORT.md](TEST-REPORT.md)):
- One-scan pairing with automatic return signaling over a Cloudflare Worker + Durable Objects (`worker/`).
- Receiver sees names/sizes/total/expiry and must Accept before any answer or transfer; Reject notifies the sender and deletes the session.
- QR carries session id, single-use join token and the sender's DTLS fingerprint (pinned by the receiver).
- Trickle ICE; no candidate pruning (IPv4/IPv6/host/srflx/prflx/TCP/relay all kept); server-measured expiry (no device-clock dependence).
- Optional TURN: short-lived credentials issued by the Worker (token stays a Worker secret). Verified against a local TURN server and a stand-in for Cloudflare's API, **not** against Cloudflare's real TURN.
- The transfer engine (chunking, backpressure, SHA-256, sinks) is unchanged.

## NOT done / NOT verified
- No physical Windows ↔ Android test, no real separate-network test, no real Cloudflare TURN test, no deployed-Worker test, no GitHub Actions run of this branch. These need the owner's accounts and devices ([TESTING.md](../TESTING.md#physical-device-checklist)).
- ICE restart is implemented but only unit-level reasoning/limited testing exists for it; it has not been exercised on a real network change.
- Cloudflare free-plan numbers were read from documentation in December 2026 and can change.

## Ideas
- Per-session relay byte accounting (not possible with the current Cloudflare API usage).
- Resume after disconnect; i18n.
