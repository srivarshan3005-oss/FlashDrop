# Security audit (local review of this branch)

This is a review by the author of the changes, not an independent audit. Scope: transfer, recovery, screen sharing, protocol, Worker (static read only) and the UI text. Environment: Linux VM, Node, mocked browser APIs; no network. **No penetration test, no real-browser test, no independent review.** The table below mixes results from an earlier session (marked *earlier*) with checks repeated in the latest pass (marked *latest*).

## Checks run
| Check | Result |
|---|---|
| `npm audit` (all dependencies) | *earlier*: 0 vulnerabilities. **Not re-run in the latest pass (no network).** |
| Search for `innerHTML`, `eval`, `new Function`, `document.write`, `window.open` in `src` | *latest*: none; UI builds nodes with `textContent` (PASS) |
| Content-Security-Policy | `default-src 'self'`, no inline script or style, `object-src 'none'`, `form-action 'none'`; the new screens add no inline styles (PASS, by inspection and existing CSP test) |
| Secret-pattern scan of the whole tree (excluding lockfiles) | *latest*: none found; `.env.example` holds only an empty placeholder (PASS) |
| Parser fuzzing: 20,000 mutated messages | only valid messages or `ProtocolError`; `__proto__` keys cannot alter a message (PASS) |
| Oversized and malformed control messages | rejected (PASS) |
| Hostile resume entries and plans | impossible entries ignored; a plan that differs from what was offered fails the transfer; a sender that skips unstored bytes is caught by the final SHA-256 and nothing is reported as saved (PASS, mocked) |
| Stored records treated as untrusted | strict field validation, id regex prevents path traversal into segment names, size and count caps (PASS) |
| `tsc` strict typecheck of `src` (TypeScript 6.0.3, ambient stubs for packages that could not be installed) | *latest*: 0 errors, 42 files; test files and Worker not typechecked here |
| Mutation testing of critical protections (`tools/mutation`) | *latest*: 22 of 22 mutants killed using the offline stand-in harness (see TEST-REPORT) |
| Independent human review, real-browser testing, WebRTC fingerprinting review | NOT RUN |

## Findings fixed during this work
1. **Race (real, found by review, now tested):** a connection drop called `suspend()` while a block write was in flight, so the two could interleave on one buffer. Writer operations are now serialized.
2. **Bug found by a new test:** `abort()` after `suspend()` deleted the stored copy. Now a no-op once the writer is no longer open.
3. Misleading UI text: "held in memory" shown for files kept in private storage; corrected.
4. History average speed would have been inflated by resumed bytes; excluded.

## Findings from the latest source review (all fixed, each with a regression test in `tests/unit/hardening.test.ts`)
1. **Sender accepted `file-result` for ids not in the offer.** Such results counted toward completion (a peer could make the sender report "completed" early) and grew a map without bound. Now ignored.
2. **Receiver queue not bounded against a peer that ignores "pause".** Only binary data was counted and only a polite sender stopped. Control text is now counted too, and the transfer fails above 32 MiB queued.
3. **Storage error while opening a file** (for example full disk) surfaced the browser's raw message. Now the same readable message as write errors.
4. **Unobserved read-ahead promise** could raise an unhandled rejection when a transfer stopped first.
5. **Screen share race:** stopping (or leaving the page) while the browser's picker was open was ignored, and the capture then went live. Now released immediately. Also `pagehide` now ends sharing.
6. **Test gaps** found by mutation testing: a truncated file whose hash matches the bytes sent, and an out-of-order `file-start`, were not covered. Tests added.
7. **In-app text** said partial transfers cannot resume (sender retry notice, Help FAQ). Corrected to match recovery.

## Six-digit pairing codes (disabled)
The Worker code-book logic exists and has 13 real Node tests, but the current client UI does not expose code generation or entry and the client API fails closed. The reason is the absence of a vetted PAKE: a manual key comparison is not equivalent to automatic authentication against a malicious signaling service. See [PAIRING-CODES.md](PAIRING-CODES.md) and [PAIRING-PAKE-ASSESSMENT.md](PAIRING-PAKE-ASSESSMENT.md).

### Review of the key check (latest session)
- **Weakness found and fixed:** the first key check was 32 bits and covered only the key. A service that sees the real key at registration could grind a substitute whose check matched within the code's five-minute life. Now 64 bits, and it also covers the lobby id, so redirecting the receiver to another lobby shows too. Test: `pairing-code.test.ts` (changes with key, with lobby, no boundary confusion).
- **Remains:** it is manual. No PAKE; a service whose users do not compare can still sit in the middle. Documented in the app and in PAIRING-CODES.md. The global brute-force breaker can be used to deny service (fails closed).
- **Not changed:** codes are still shown until their lifetime ends even after one is used; harmless because they are single use.

## Worker (static read, not executed)
Reviewed: origin allow-list applied to every route including WebSocket upgrades; tokens stored only as SHA-256 hashes and compared in constant time; join token single-use; per-socket message cap; bounded JSON bodies; session and lobby expiry by alarms; rate limiter keyed by hashed IP. Observations, **not changed** (the Worker was not to be modified): an unset `ALLOWED_ORIGINS` makes every request return a generic 500 instead of 403 (still denies); lobby claims draw on the same limiter budget as session creation; requests without `CF-Connecting-IP` share one rate-limit bucket. The Worker suite needs workerd and was **not run** in the latest pass.

## Actual protections (no more is claimed)
QR and Local pairing paths use the `noise-handshake` NNpsk0 implementation plus `@noble/ciphers` ChaCha20-Poly1305 in `src/core/secure-channel.ts`; QR keys are carried in the URL fragment, and Local mode exchanges a fresh key in the local pairing codes. These application-layer channels fail closed on handshake or record-integrity errors. Six-digit lobby pairing is disabled because it has no PAKE. Screen-sharing video uses WebRTC DTLS-SRTP and a media gate tied to the Noise handshake; it is not encrypted by the data-channel Noise wrapper. Integrity of received files also comes from the SHA-256 check, including after a resume (the sender verifies the stored prefix byte for byte before skipping it).

## Residual risks
- A peer you accept can send you data you do not want; FlashDrop never opens received files and warns about program files.
- Stored partial files and records sit unencrypted in the browser's private storage and `localStorage` for up to 24 h (6 h when finished). Anyone with access to your browser profile can read them. Turn recovery off on shared computers.
- A malicious sender can make you spend disk space up to the size you approved.
- A malicious receiver can make a sender hash its files once (bounded by the file sizes).
- A peer can send a steady stream of `ping` messages, each answered with a `pong`; not rate-limited (bounded only by the connection).
- Transfer history entries read from `localStorage` are shape-checked only and rendered as text.
- Local-mode codes are bearer data: anyone who sees both codes during pairing could interfere; use them in person.
- Screen content is visible to the viewer you connect; there is no per-window redaction.
