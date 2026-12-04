# WebRTC notes

- One `RTCPeerConnection` and one ordered, reliable DataChannel per session. Signaling is manual (see [PAIRING.md](PAIRING.md)); ICE gathering is completed (up to 6 s) before the code is produced, so a single code carries all candidates (no trickle).
- **Local mode (default):** no ICE servers. Works on the same Wi-Fi/LAN/hotspot using host candidates. Chrome hides local IPs behind mDNS names (`*.local`); same-network peers normally resolve them, but some networks block mDNS. If so, try a phone hotspot or enable STUN.
- **STUN mode (optional):** adds public STUN servers so peers behind typical home NATs can connect across the internet.
- **No TURN.** GitHub Pages cannot host a relay and FlashDrop will not silently depend on a third party one. Symmetric NATs, CGNAT, and firewalls that block UDP will fail; FlashDrop reports a timeout (30 s) or ICE failure with an explanation and never reports a connection that did not happen.
- Throughput is bounded by the network and by browser SCTP behavior. Chunk size is configurable (16–256 KiB; default 64 KiB).
- Browser support: WebRTC DataChannels work in current Chrome, Edge, Firefox and Safari. Streaming to disk requires the File System Access API (Chromium on computers); other browsers use the memory fallback.
