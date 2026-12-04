# Security

## Model
- **Transport:** WebRTC DataChannels run over DTLS, so bytes between the two browsers are encrypted in transit. This is WebRTC's built-in transport security; FlashDrop adds **no extra application-layer encryption**.
- **Authentication:** There is no server or account. Each connection code embeds the device's DTLS fingerprint. If an attacker could alter codes while you pass them (for example a compromised chat), they could sit in the middle. Both screens show a **verification code** derived from both fingerprints. If the codes match, the fingerprints were not swapped. Compare it (read aloud) before accepting sensitive files.
- **Consent:** nothing is written until the receiver accepts. Offers over the receiver's size limit are refused automatically.
- **Integrity:** SHA-256 per file is computed while sending and verified on receipt, and partial or mismatched files are discarded. The hash travels over the same channel, so it detects corruption, not a malicious peer.

## Hardening implemented
- Strict validation of every control message (types, ranges, sums, file counts, sizes); garbage is ignored; binary data before approval or beyond announced size fails the transfer.
- Filename/path sanitising: separators, `..`, absolute paths, Windows reserved names, trailing dots, control and bidi-override characters, length limits; duplicates get ` (n)` suffixes; directory saves never overwrite existing files.
- Codes: size limits, decompression-size limit (bomb protection), 10-minute expiry, wrong-direction detection.
- No `innerHTML`; strict Content-Security-Policy (`script-src 'self'`, no inline scripts, `object-src 'none'`).
- Received files are never opened or executed. Program-type files get a warning.
- No telemetry; no logging of file names or contents.
- `npm audit` is part of CI; CodeQL and Dependabot are configured.

## Limits and non-claims
- Not independently audited. Do not rely on it as the sole protection for highly sensitive data.
- A malicious sender can still offer large or numerous files within the limits; you can decline.
- Pairing QR codes reveal your device name and network candidate addresses (private LAN addresses, or public address if STUN is enabled) to whoever scans the QR code.
- Memory-mode receivers hold files in RAM until saved.

Report vulnerabilities privately via GitHub Security Advisories on the repository.
