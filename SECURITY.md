# Security

FlashDrop has **not** been independently audited. This document states what is designed and what is tested.

## Threat model

| Threat | Mitigation | Verified by |
|---|---|---|
| Someone guesses a session | 256-bit session id; ids not issued by the namespace are rejected before reaching a Durable Object; 128-bit tokens; only hashes stored; constant-time compare | Worker integration tests |
| QR code replay / second device | Join token is single use; second device gets `already-used`; session deleted on end | Worker + e2e tests |
| Unauthenticated access | First message must be `auth`; otherwise the socket is closed (4003) | Worker tests |
| Signaling message injection | Strict schema per type; direction enforced per role; unknown fields dropped; control/bidi characters stripped; 64 KiB frame cap; 400 messages per socket; candidate grammar | Worker + unit tests |
| Malicious or compromised signaling server swapping the sender's offer | QR carries the sender's DTLS fingerprint; receiver rejects any offer that differs | Unit test (forged fingerprint) |
| Receiver sent files it did not approve | Nothing starts before Accept; the data-channel announcement must equal the approved manifest | Unit + e2e tests |
| Hostile QR content | Link must be exactly this app's origin and path with the exact field format | Unit + e2e tests |
| Path tricks in file names | Names sanitised on receipt (existing `sanitize.ts`) | Unit tests |
| Corruption / truncation | SHA-256 per file; sender shows "delivered" only after receiver confirms | Unit + e2e tests |
| Abuse of the free service | Origin allow-list, per-network and daily caps | Worker tests |
| Secrets in the browser | Only `VITE_SIGNALING_URL` (public) is configured in the frontend. The Cloudflare TURN token lives only as a Worker secret; browsers receive temporary credentials | e2e test checks the token never appears in signaling frames |
| Third-party scripts / tracking | None. CSP limits connections to the app itself plus the one configured signaling origin | Build check in CI |

## Not protected / limitations

- The signaling operator (you) can see file names, sizes and IP addresses of the two devices, and can deny service. It cannot read or alter file contents or impersonate the sender.
- Someone who photographs or watches your QR code before the receiver scans it can scan it first. The QR works once and expires in 5 minutes; the real receiver would then see "already scanned". Show it only to the person you intend.
- The `ALLOWED_ORIGINS` check stops other *websites* from using your Worker through browsers; it does not stop non-browser clients.
- A connection never survives a restart; resumable receiving (see [docs/RECOVERY.md](docs/RECOVERY.md)) stores partial data unencrypted in the browser's private storage until it expires or you delete it. No independent audit; [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md) is a self-review. Browser and OS security apply.

## Reporting

Open a private security advisory on the GitHub repository.


## v0.3 additions

- Global Direct and Local never use a relay (enforced on both devices; see [GLOBAL-DIRECT-MODE.md](GLOBAL-DIRECT-MODE.md)).
- Lobby: multi-use join token only lets a device *ask*; the sender approves each one; every receiver then gets its own single-use session token. Tokens are stored hashed except the receiver's pending ticket, which lives in the lobby object until the lobby ends. Caps: 8 receivers, 32 pending requests, 64 claims, 400 polls per claim.
- Local codes are size-limited, decompression-limited and validated; relay candidates are stripped.
- Received text is shown with `textContent` only, control characters are removed, links are never opened automatically.
- Not independently audited.

## Audit of this release (self-review, not independent)

- **Worker:** origin allow-list on every route (browser clients only); hashed tokens with constant-time comparison; single-use join tokens; direction rules per role; frame, rate and socket caps; TURN credentials only after authentication and capped per socket and network; generic error bodies. New in this release: lobby JSON bodies are read with a hard 2,000-byte limit whether declared or streamed, instead of being buffered first (`readSmallBody`, covered by a Worker test).
- **Frontend:** strict CSP in production (`script-src 'self'`, `style-src 'self'`, no `unsafe-inline`, no `unsafe-eval`; CSS is a real file). Development uses a random per-start style nonce only. No source maps are shipped. No secrets are in the repository (the e2e files contain fake test constants). The service worker caches only same-origin precached files, never signaling traffic or file data. Local storage holds settings, theme and history metadata (names, sizes, times), never file contents. Received text is rendered as text; previews exclude SVG and never render HTML.
- **Known residual risks (not fixable at zero cost):** the Origin check is not authentication, so a non-browser client can spoof it and exhaust the daily session cap; anyone who sees a multi-receiver QR can fill its pending-request slots until the sender ends the lobby; lobby claims count against the daily cap before the token is checked; GitHub Pages cannot send response headers, so `frame-ancestors` (clickjacking protection) is unavailable and the CSP is delivered in a meta tag.
- **Dependencies:** `npm audit` reports 0 vulnerabilities for the app (including dev tools) and the Worker. The four earlier findings were in the test-only package `node-turn` (its unused command-line script pulls `js-yaml` 3 and `log4js` 6.3 with `flatted` 2). They are cleared by npm `overrides` scoped to `node-turn` (`js-yaml` 5.5.1, `log4js` 6.9.1). FlashDrop only uses the library part of `node-turn`, which loads neither; the TURN-based browser tests still pass.

## Recovery and screen sharing
See [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md) for the review of the resume protocol, stored records and screen sharing, including what was and was not tested.

## Update 2026-12-11 (overrides earlier six-digit statements here and in other documents)
The cleartext fallback is removed. Online QR/link sessions fail closed without a key. Six-digit joining is disabled in the UI; PAKE is not implemented. Local mode now runs the same Noise handshake: the offer code carries a one-time key and the handshake is bound to both DTLS fingerprints. Anyone who obtains the offer code obtains the key, so exchange it privately. Old keyless codes are rejected.
