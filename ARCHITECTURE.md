# Architecture

```
GitHub Pages (static PWA)  ──HTTPS/WSS──▶  Cloudflare Worker + Durable Objects  (metadata only, optional TURN credentials)
        │                                              
        └────── WebRTC data channel (encrypted) ◀──────▶ other device        direct, or via a TURN relay when blocked
```

| Layer | Files | Notes |
|---|---|---|
| UI | `src/ui/*`, `src/main.ts` | Vanilla TypeScript, hash routing, `#/join/...` deep link |
| Session glue | `src/app/session.ts` | One `Session` per transfer; receiver approval handed to the engine |
| Pairing | `src/core/pairing.ts` | `SenderPairing` / `ReceiverPairing` state machines; framework-free, unit tested with real WebRTC |
| Signaling client | `src/core/signaling.ts` | WebSocket + REST client, reconnect, replay, TURN request |
| Peer | `src/core/rtc.ts` | RTCPeerConnection wrapper: trickle ICE, pin check, restart, path detection |
| Link | `src/core/signal-link.ts` | QR link build/parse/validate |
| Shared protocol | `src/shared/signaling-protocol.ts` | Message schemas and validation, used by **both** browser and Worker |
| Transfer engine | `src/core/transfer.ts`, `protocol.ts`, `sink.ts`, `sanitize.ts` | Unchanged chunking, backpressure, SHA-256, sinks |
| Signaling service | `worker/src/index.ts` | `SessionRoom` and `Limiter` Durable Objects |

The transfer engine was preserved; only how the connection is established changed. The old copy/scan-code signaling (`FD1.` payloads, `slimSdp`, verification code, offer/answer QR screens) was removed.
