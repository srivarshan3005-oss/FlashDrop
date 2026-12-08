# Global Direct mode

Goal: send files across the internet, device to device, with **no relay of any kind**.

## What the internet is used for

Only pairing and negotiation: the Worker passes the session offer/answer and ICE candidates between the two devices. **File bytes never go through the Worker or Durable Objects, and no file is uploaded anywhere.** The Worker has no code path that accepts file payloads (data-channel traffic never touches it).

## Policy (enforced on both devices)

1. The sender's link carries a `.d` flag; the receiver reads it and applies the same policy itself, so a modified sender cannot weaken the receiver.
2. No TURN server is ever configured (`Peer` filters `turn:`/`turns:` URLs, ignores TURN credentials, and the app does not request them).
3. Remote relay candidates are dropped and counted (`Peer.blockedRelay`).
4. The data channel is not announced to the app until the **selected ICE pair is verified as non-relay** (`verifyDirect`, via `getStats`). Relay or unknown means the connection is failed and nothing is transferred.
5. On failure the app explains why, shows safe diagnostics (candidate types only, never IP addresses), and offers Retry or Cancel. It never falls back silently.

## Sequence

Sender creates a session, QR and a pairing code (the link) are shown, the receiver scans or pastes it, offer/answer/candidates are exchanged through the Worker, ICE checks run, the selected path is verified, the DataChannel opens, files stream with backpressure, each file is verified with SHA-256, and both devices show the result.

## Why it can fail (honest limits)

Distance is irrelevant to WebRTC; the network path is what matters. Direct connections commonly fail with carrier-grade NAT (most mobile data), symmetric NAT, enterprise firewalls that block UDP, some VPNs, and networks without a working STUN path. Global Direct needs STUN to discover public addresses (it contacts public STUN servers, which see your IP but not your files). The target of "100,000 km or more" is not a property this software can guarantee or test; the app cannot do better than the real network path allows.

## Verification status

Real WebRTC in Node (werift): a `.d` link pairs, both sides report a verified direct path, no TURN request is made even when TURN is available, remote relay candidates are dropped, TURN URLs are never passed to the peer connection.

Real Chromium with the real Worker and a real TURN server available (`tests/e2e/modes.spec.ts`): the transfer completes over a verified direct path; with the forced-relay switch on it still does; and with every non-relay candidate sabotaged, Online mode connects through the relay while Global Direct fails with the explanation, sends **no** TURN credential request (checked on the signaling frames and on the credential service's call log), and transfers nothing.

**Not verified:** two real separate networks, real NAT types, phones, other browsers. The 100,000 km figure is not something that can be measured or promised; WebRTC connectivity does not depend on distance.
