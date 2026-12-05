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
- No resume after interruption. No audit. Browser and OS security apply.

## Reporting

Open a private security advisory on the GitHub repository.
