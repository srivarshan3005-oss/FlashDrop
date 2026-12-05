# WebRTC details

- **Trickle ICE.** The offer is created immediately (no waiting for candidate gathering); candidates are sent as they are found. The old 6-second "wait for gathering" and its slow-STUN failures are gone.
- **Nothing is pruned.** The previous code kept one candidate per type and dropped IPv6/extra interfaces and `prflx` candidates to fit a QR code. Every candidate the browser produces is now relayed (validated, see below), including IPv4, IPv6, host, server-reflexive, peer-reflexive, TCP and relay candidates.
- **Candidate validation.** Candidates relayed through signaling must match a strict grammar (tested against real Chrome, Firefox, IPv6, mDNS, TCP and relay shapes). A real-browser test found that an earlier version of that grammar rejected Chrome's `network-id`/`network-cost` attributes; this is now covered by unit tests.
- **Ordering.** Candidates are held until the SDP that precedes them has been sent; the remote side queues candidates that arrive before its remote description is set, and ignores duplicates.
- **STUN.** Public STUN (Google, Cloudflare) is on by default and can be turned off in Settings (then only same-network connections work).
- **TURN.** Optional, requested from the signaling Worker after the receiver joins/accepts. Direct routes are preferred automatically by ICE; the app reports "through a relay server" only when the browser's own statistics say the selected route is a relay.
- **Encryption.** DTLS on the data channel, fingerprint pinned by the QR code.
- **Failure and recovery.** `failed` ends the attempt with an explanation; `disconnected` gets an 8 s grace period, then one sender-driven ICE restart (answered by the receiver, pin re-checked) if signaling is still open; otherwise an honest failure. Connect timeout is 45 s.
- **Path reporting.** `getStats()` selected candidate pair → `direct` or `relay`.
- **Testing a relay.** In e2e builds only (`vite build --mode e2e`), adding `?relay=1` to the URL forces relay-only ICE. It is not available in production builds.
