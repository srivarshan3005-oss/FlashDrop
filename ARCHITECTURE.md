# Architecture

```
UI (src/ui)  →  session state (src/app/session.ts)  →  core (src/core)
                                                        ├ signaling.ts  connection codes (offer/answer ↔ text)
                                                        ├ rtc.ts        RTCPeerConnection + DataChannel wrapper (Peer)
                                                        ├ transfer.ts   Sender / Receiver state machines
                                                        ├ protocol.ts   message validation, limits, Channel interface
                                                        ├ sink.ts       where received bytes go (disk file, folder, memory)
                                                        ├ sanitize.ts   filename/path safety
                                                        └ store.ts      settings + history (localStorage, metadata only)
```

**One DataChannel** (`flashdrop`, ordered, reliable) carries JSON control messages (strings) and raw file chunks (ArrayBuffers). Flow: `offer` → receiver user decides → `accept`/`reject` → per file `file-start`, binary chunks, `file-end{sha256}` → receiver replies `file-result` → `done`. `pause`/`resume`/`cancel` can be sent by either side.

**Memory bounds.** Sender reads the file in chunks via `Blob.slice`, never whole, and waits when `bufferedAmount` exceeds 1 MiB (backpressure). The receiver cannot throttle WebRTC directly, so when its processing queue exceeds 8 MiB it asks the sender to pause, and resumes below 2 MiB.

**Progress honesty.** Sender progress is `bytesSent − bufferedAmount`; receiver progress is bytes written. Speed is a 3 s sliding window of those real counts. Nothing is simulated.

**Roles.** The device that creates the first code is the sender for that connection; the other is the receiver. After a transfer finishes, more transfers can follow on the open connection.

**Testability.** `Channel` is a minimal interface, so the engine is tested over an in-memory channel (mocked), over real WebRTC in Node (`werift`), and in real browsers (Playwright).
