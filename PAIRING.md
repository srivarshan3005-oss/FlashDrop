# Pairing

FlashDrop pairs devices only by scanning QR codes (serverless signaling). No account or signaling server is required. Public STUN is enabled by default to improve connections across different networks. A QR code contains a compressed WebRTC offer or answer and expires after 10 minutes. It never contains file contents or names.

1. Sender chooses files → **Create connection** → displays the sender QR.
2. Receiver opens **Receive** and scans the sender QR with the device camera.
3. Receiver displays a reply QR; sender opens **Scan receiver QR** and scans it.
4. WebRTC connects directly. Both devices show the same six-digit verification code. You only compare it by eye; it is never typed in.
5. Receiver checks the code and approves or declines the incoming files.

Manual code entry, copy/paste pairing, and text-code sharing are not supported in the QR-only interface. Both devices need a working camera and must allow camera access to FlashDrop over HTTPS. If a device cannot scan a QR code, pairing cannot continue on that device.

Failure handling: wrong QR kind, damaged QR payloads, expired or future-dated payloads, and non-FlashDrop QR codes produce a specific message. Camera permission denial and missing cameras show instructions to enable access or use a device with a camera. Codes are only meaningful for this one connection attempt.

QR codes contain only connection signaling data, never file contents or names. If a connection payload is too large for a QR code, start a new connection.
