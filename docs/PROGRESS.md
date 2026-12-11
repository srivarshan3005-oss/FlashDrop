# Progress and handoff

**This project is not finished.** Authoritative status is in [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md) and the requirement matrix in [TRACEABILITY.md](TRACEABILITY.md). The QR/Local secure-channel source is implemented; six-digit-only pairing is disabled pending audited PAKE; native projects remain unbuilt/unverified; and the full real test suite has not been run on the current revision. Other statements:

- what each feature does and how it was verified: [FEATURES.md](../FEATURES.md)
- what was run, what failed and what was not run: [TEST-REPORT.md](TEST-REPORT.md)
- how to run and test: [INSTALLATION.md](../INSTALLATION.md), [TESTING.md](../TESTING.md)

## Not verified (needs your devices, accounts or networks)

- Windows 11 / Windows PowerShell 5.1 execution of the scripts.
- Firefox, Safari/WebKit, Android and iOS browsers, real cameras.
- Real separate networks, NATs, carrier-grade NAT, guest-Wi-Fi isolation, three to eight real receivers.
- The deployed Cloudflare Worker (it must be redeployed with this version for several receivers), and Cloudflare's real TURN service.
- ICE restart on a real network change.

## Ideas, not planned

Translations; per-session relay byte accounting; resuming a *send* (only receiving resumes today, see [RECOVERY.md](RECOVERY.md)). The broader catalogue is in [ROADMAP.md](ROADMAP.md).
