# WebRTC notes

- One `RTCPeerConnection` and one ordered, reliable DataChannel per session. Signaling is manual (see [PAIRING.md](PAIRING.md)); ICE gathering is completed (up to 6 s) before the code is produced, so a single QR code carries all candidates (no trickle).
- **STUN mode (default):** adds public Google and Cloudflare STUN servers so peers behind typical home NATs can often connect across the internet. These providers can see the public IP address and port, but do not receive file contents.
- **Local-only mode (optional):** turn STUN off in Settings to use host candidates only on the same Wi-Fi/LAN/hotspot. Chrome may use mDNS names for local addresses; some networks block mDNS.
- STUN does not relay traffic. Some symmetric NATs, carrier networks and restrictive firewalls still require TURN; no TURN relay is included in this free static deployment.
- **No TURN.** GitHub Pages cannot host a relay and FlashDrop will not silently depend on a third party one. Symmetric NATs, CGNAT, and firewalls that block UDP will fail; FlashDrop reports a timeout (30 s) or ICE failure with an explanation and never reports a connection that did not happen.
- Throughput is bounded by the network and by browser SCTP behavior. Chunk size is configurable (16–256 KiB; default 64 KiB).
- Browser support: WebRTC DataChannels work in current Chrome, Edge, Firefox and Safari. Streaming to disk requires the File System Access API (Chromium on computers); other browsers use the memory fallback.
