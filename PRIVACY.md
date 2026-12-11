# Privacy

No accounts, ads, analytics, telemetry, cloud file storage or AI services. Files go device to device.

## What each external service can see

| Service | Used for | Can see | Cannot see |
|---|---|---|---|
| GitHub Pages | Serving the app | The usual web request data (IP, user agent) | Anything you transfer |
| FlashDrop signaling Worker (Cloudflare) | Passing connection details after the QR scan | File names, sizes and the sender's device name (the manifest), IP addresses and network candidates, DTLS fingerprint, timing | File contents. Nothing is persisted or logged by the code; session state is deleted on completion or expiry |
| STUN servers (Google, Cloudflare), if enabled in Settings (default on) | Learning your public address | Your IP address and port | Anything else |
| TURN relay (Cloudflare), only if the operator enabled it **and** no direct route works | Relaying blocked connections | That an encrypted relay session exists, its volume and the two IP addresses | File contents (DTLS-encrypted end to end) |

Cloudflare and Google operate under their own privacy policies and may keep standard network logs; that is outside this project's control.

## On your device

Device name, settings and optional history (names, sizes, times) in local storage. Delete history any time. File contents are never stored by FlashDrop.

## Minimum data in the QR code

Session id, one-time token and a certificate fingerprint. No file names, no personal information.


## v0.3 additions

Preferences and appearance are stored locally. With several receivers the connection service sees each device's name and your approve/decline decision, never files. Local mode uses no service. Notifications, wake lock and the app badge are local browser features. Exports contain only names, sizes, times and measured speeds.

## Recovery data (resumable receiving)
When Settings > Resumable receiving is on, partial received files are kept in the browser's private storage for up to 24 hours (finished unsaved files up to 6 hours), and a list of them (file name, path, size, type, the sender's chosen label, timestamps; no contents, no hashes) is kept in `localStorage`. Nothing is sent anywhere. "Delete stored files now" and turning the setting off delete all of it. See [docs/RECOVERY.md](docs/RECOVERY.md).
