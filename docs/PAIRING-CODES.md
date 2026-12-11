# Six-digit pairing codes — disabled pending PAKE

**Current release state:** six-digit-only pairing is disabled in the sender and receiver interfaces. The client entry point fails closed. The Worker code-book implementation and its tests remain in source, but users cannot start a six-digit pairing flow. Do not deploy or describe these endpoints as a secure pairing feature until an audited PAKE with protocol versioning and binding to the actual WebRTC connection fingerprints has been integrated and independently reviewed.

The historical design below explains why this restriction exists; it is not an instruction to use the feature.

## Historical design (not enabled in this release)
1. The sender opens "Several receivers" and presses **Show a 6-digit code**. The Worker checks the sender token **and** join token of that lobby, then returns six random digits.
2. The receiver opens **Receive → Camera not working?** and types the digits.
3. The Worker returns the lobby's join details **once**; the receiver then joins the lobby exactly as if it had scanned the QR code.
4. **The sender still approves each device** by name. Nothing is transferred without that approval and the receiver's own Accept.

## Protections (all enforced server-side)
| Protection | Value |
|---|---|
| Lifetime | at most 5 minutes (and never longer than the lobby) |
| Use | single use; a new code for the same lobby replaces the old one |
| Randomness | `crypto.getRandomValues`, rejection sampling (no modulo bias) |
| Active codes | at most 200 at once, so a single random guess succeeds with probability at most 200 / 1,000,000 |
| Wrong guesses per client (hashed IP) | 8 per 10 minutes, then refused (even the right code) |
| Wrong guesses overall | 150 per 10 minutes, then every redeem is refused until it clears (fails closed; this can be abused to deny service) |
| Oracle | unknown, expired, used and malformed codes give the identical answer |
| Privacy | per-client failure lists stay in memory and are never written to storage; stored data is codes (5 minutes) and global failure timestamps |

## Trade-off you must know about (reduced, not removed)
The QR code carries the sender's DTLS certificate fingerprint inside the link, so the connection service never gets to choose it. With a six-digit code the **service delivers the fingerprint**, so a malicious or compromised service could in principle substitute its own and sit in the middle.

**Mitigation (a visible key check, not an automatic one):** a value such as `3F9A-0C21-7B44-D0E5` (64 bits of SHA-256 over the **lobby id and the device key**). The sender shows the check of what it really created; the receiver shows the check of what the service handed it. If a service redirected the receiver to another lobby or substituted a key, the two values differ.
- **It is a human comparison.** Nothing is blocked automatically, and it protects only people who actually compare it.
- **Why 64 bits:** the first version used 32 bits. A service that learns the real key when the code is registered has five minutes to find a substitute key whose check matches; about 2^32 candidates can be hashed in seconds on a GPU, so 32 bits was not enough. At 64 bits the same search is out of reach in that window.
- **Still not covered:** a service that substitutes the key AND whose user never compares. A fully automatic fix would authenticate the key with the digits themselves (a PAKE such as SPAKE2). That changes the protocol and could not be tested here, so it was **not** implemented.

**Current recommendation: use the QR code or paste the full QR pairing link. Six-digit-only joining is disabled.**

## Evidence
- `worker/test/codes.test.mjs`: 13 tests, run with real Node (`node --experimental-strip-types --test worker/test/codes.test.mjs`), all passing in this review. This verifies the Worker code-book helper only, not the client pairing feature.
- `tests/unit/pairing-code.test.ts`: current source has four fail-closed policy tests; not run here because Vitest could not be installed.
- `worker/test/integration.test.mjs` (5 new tests on real workerd) and `tests/e2e/modes.spec.ts` (2 new tests): **written, never run** (no workerd, no browsers runner here).
- Not tested: a deployed Worker, real brute-force pressure, multi-instance behaviour, the `CodeDirectory` migration on a live account. **The Worker was not deployed.** Deploying adds migration `v3` (adds one class, touches nothing existing).
