# Pairing

A **connection code** is `FD1.` + base64url(deflate(JSON{version, kind, SDP, created time, device name})). The SDP is trimmed of unused lines to keep it QR-sized. Codes expire after 10 minutes.

1. Sender chooses files → **Create connection** → shows an *offer* code (text + QR).
2. Receiver pastes/scans it → shows an *answer* code (text + QR).
3. Sender pastes/scans the answer → **Connect**. WebRTC connects directly.
4. Both show the same six-digit verification code. Receiver approves or declines.

Failure handling: wrong code kind, damaged/truncated codes, expired or future-dated codes, oversized input, and non-FlashDrop QR codes each produce a specific message. Camera permission denial and missing cameras fall back to paste. Codes are only meaningful for this one connection attempt. QR codes contain only the connection code, never file contents or names.

If a code is too long for a QR code, the QR is hidden and Copy remains.
