# Progress and handoff

All planned implementation is finished. The authoritative statements are:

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

Resume after a dropped connection; translations; per-session relay byte accounting.
