# Automatic pairing authentication (PAKE): assessment

**Decision: not implemented; six-digit joining is disabled in the current UI and the client API fails closed.** The old manual 64-bit key comparison is not equivalent to PAKE and is not used as a reason to expose six-digit joining. No automatic man-in-the-middle protection is claimed.

## Problem
In six-digit-code pairing the Worker returns the sender's DTLS key fingerprint to the receiver. A malicious or compromised
Worker could substitute its own. Today this is detected only if users compare the key-check strings.

## What a sound fix looks like
A balanced PAKE (CPace or SPAKE2) keyed by the six-digit code, relayed through the Worker, then bound to both DTLS fingerprints
(channel binding), so a substituted fingerprint makes the confirmation fail without any user comparison. A six-digit code only
limits an attacker to one online guess per session, so the existing Worker rate limiting and one-time codes must stay.

## Why it was not shipped
- Vetted, audited JavaScript PAKE libraries were not found. npm has `spake2` (unaudited, version 1.0.2, authorship and review
  status unverified) and OPAQUE libraries (`@cloudflare/opaque-ts`, `@serenity-kit/opaque`), but OPAQUE is asymmetric
  (client/server with a stored password record) and does not fit peer pairing with a throwaway code.
- `@noble/curves` is audited but provides primitives only; composing CPace from it would be hand-rolled protocol code, which was
  ruled out.
- A protocol change affects Worker, sender, receiver and tests, and cannot be validated against real browsers here (Playwright
  could not be installed).

## Next step if wanted
Have a reviewer vet a CPace implementation (for example a maintained library with test vectors from the CFRG draft), add it behind a
protocol version flag so old links still work with the manual check, add test vectors plus a Worker-substitution test, and
update `SECURITY.md`.

## Update: what WAS implemented (QR sessions)
Application-layer end-to-end encryption (`src/core/secure-channel.ts`), wired into pairing for every QR/lobby session:
- Handshake: **Noise NNpsk0** (X25519, ChaCha20-Poly1305, SHA-256) from the maintained `noise-handshake` library. The pre-shared key is a fresh
  random 32-byte value in the QR link's fragment (`#.../.k<key>`), which browsers never send to a server. Prologue = session id + sender
  fingerprint, so the handshake is bound to that session.
- Transport: the Noise CipherState nonce rules (64-bit counter per direction, never reused) with the audited `@noble/ciphers` ChaCha20-Poly1305,
  records of at most 65535 bytes, an authenticated "last record" flag, any gap/replay/reorder/tamper fails and closes the channel.
- No downgrade: a QR session refuses cleartext. Wrong or missing key => the sender fails the connection (tests: wrong key, no key, tamper, replay, cleartext).
- **Six-digit codes:** the code carries no strong secret, so no automatic authentication is possible without a PAKE. The code-book Worker routes remain in source, but the current sender and receiver UI do not expose them, and the client join function rejects six-digit-only attempts. A true PAKE for codes is still not implemented.
- Not covered: local/offline link-exchange mode and screen sharing are not wrapped. No forward secrecy beyond one session; not post-quantum.
