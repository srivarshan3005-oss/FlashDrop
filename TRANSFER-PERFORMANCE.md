# Transfer performance

## The 1,000 GB in 5 seconds target

That needs about 200 GB/s of sustained payload throughput (about 1.6 Tbit/s, more with protocol overhead). **It has not been achieved and cannot be claimed.** No phone, laptop, Wi-Fi link or ordinary internet connection delivers that, and a single browser DataChannel is far below it. FlashDrop is built to be as fast as the real network and hardware allow and to report only what it measures.

## What was engineered

Streaming slices (no whole-file reads); at most one read-ahead slice; bounded send buffer with `bufferedAmountLow` backpressure; adaptive chunk/buffer tuning (16-256 KiB, capped by the negotiated SCTP limit); optional bandwidth limit; streaming SHA-256; disk streaming via the File System Access API where available; a global memory budget split between active receivers; a concurrency cap for several receivers.

## Measured results (labelled)

All rows below are **loopback in one Node process using werift (a JavaScript WebRTC stack)**, not a browser, not a network, not two devices. The receiver discards bytes after hashing, so there are **no disk writes**. One receiver. Environment: Node 22, Linux VM, 1 vCPU Xeon 2.3 GHz, 4 GB RAM. Raw data: `docs/benchmarks/loopback-werift.json`. Reproduce with `npm run bench` (`BENCH_SIZES=100,500,1024`).

| Size | Adaptive | Time | Average | Peak | Verified | CPU time (both peers) | RSS | Heap |
|---|---|---|---|---|---|---|---|---|
| 100 MB | off | 8.07 s | 12.4 MB/s | 15.9 MB/s | yes | 7.4 s | 152 MB | 28 MB |
| 100 MB | on | 7.64 s | 13.1 MB/s | 16.1 MB/s | yes | 6.9 s | 150 MB | 25 MB |
| 500 MB | off | 33.2 s | 15.1 MB/s | 17.9 MB/s | yes | 32.2 s | 158 MB | 22 MB |
| 500 MB | on | 32.8 s | 15.3 MB/s | 17.3 MB/s | yes | 31.8 s | 154 MB | 23 MB |
| 1 GB | off | 61.9 s | 16.5 MB/s | 18.7 MB/s | yes | 60.8 s | 147 MB | 27 MB |
| 1 GB | on | 64.3 s | 15.9 MB/s | 17.8 MB/s | yes | 63.1 s | 152 MB | 32 MB |

What this shows: integrity verified at every size, and memory stays flat (heap about 25-30 MB) as the file grows tenfold, so buffering is bounded. The speed (about 16 MB/s) is the limit of the single-core JavaScript WebRTC stack here and says nothing about browsers or networks. Adaptive tuning made no measurable difference in this CPU-bound setup.

**Not run:** 5 GB and 10 GB (the 300-second command limit of this environment; at about 16 MB/s they would take 5 and 10 minutes), sender and receiver CPU separately, disk write speed, any real network, any physical device, several receivers under load, real internet. Treat any performance claim beyond the table as unverified.

## In the app
The Tools screen has a loopback benchmark that runs in your browser (also labelled loopback) and every transfer shows measured speed, peak, latency and chunk size.

## Stage 1 audit (this change)

**Evidence gathered.** Source trace of `src/core/transfer.ts`, `sink.ts`, `tuner.ts`, `rtc.ts`, `ui/screens.ts`; baseline loopback runs; SHA-256 microbenchmark; two screenshots of real transfers (laptop to phone about 2.09 MB/s with a 3.23 MB/s peak; phone to laptop 383 KB/s to 933 KB/s with 2.18 to 5.63 MB/s peaks). **No real-device benchmark was run by the author of this change.**

| Finding | Where | Evidence | Status |
|---|---|---|---|
| Receiver flow control was stop-and-go: one `pause` at 8 MiB queued, `resume` at 2 MiB, so the sender went fully idle and the SCTP window could restart cold. The graphs in the screenshots oscillate in that way. | `transfer.ts` `Receiver.enqueue` | code reading; screenshots | **Hypothesis, not proven on hardware.** Replaced by a cumulative-ACK window (below). |
| Progress and speed were computed on the sender as `sent - bufferedAmount`, i.e. bytes that left the send buffer, not bytes the receiver stored. | `Sender.delivered()` | code reading | Fixed: progress is receiver-committed bytes when the receiver acks; old receivers keep the old estimate. |
| Receiver showed no chunk size ("-"). | `Base.chunkNow` never set on `Receiver` | screenshots; code | Fixed. |
| Browsers without a save dialog (Chrome on Android) buffered the whole file as JS memory chunks, capped by `deviceMemory`. | `ui/screens.ts` `memLimit`, `MemorySink` | code reading | New OPFS sink writes to private storage in 1 MiB blocks; memory stays bounded. **Not tested on a phone.** Which sink the phone in the screenshots used is unknown. |
| Data-path progress callbacks ran on every chunk (snapshot copies 120 samples each time). | `Sender.run`, `Receiver.handle` | code reading | Throttled to 10 per second; a unit test bounds the call count. |
| SHA-256 is not the bottleneck at the observed speeds. | `@noble/hashes` | about 196 MB/s in Node on the test VM (phones are slower, still far above 2 MB/s) | No change. A hashing worker is **not justified by this evidence** and was not added. |
| "Direct" in the UI includes server-reflexive candidates; it means no relay, not same-LAN. | `core/diagnostics.ts` `analyzeStats` | code reading | Not changed. Check Diagnostics for host/host if you expect a local path. |
| Phone hotspots can cap tethering throughput or run on 2.4 GHz. | outside the app | not measurable here | Test both devices on the same ordinary Wi-Fi router to separate this from the app. |

**What changed.** The receiver sends cumulative `ack` messages (every 512 KiB, at every file end, and once on accept). The sender keeps at most 6 MiB un-acked, below the receiver's 8 MiB emergency pause, so a current sender never trips the pause. Old peers ignore `ack`; a current sender talking to an old receiver falls back to the previous behaviour (tested). Storage errors such as a full disk now fail the transfer with a clear message.

**Measured effect (loopback, werift, this VM, 100 MB, same machine, original commit vs modified):** original 7.3 to 7.7 s; modified 7.5 to 8.6 s. That is no measurable difference, which is expected: this setup is limited by the JavaScript WebRTC stack on one core and has no stalls to remove. **It does not show whether the real-device problem is fixed.** The new unit tests prove the window bounds in-flight data and that progress is receiver-committed; they do not prove higher speed.

**Not run:** any real phone or laptop, Wi-Fi or hotspot test, Playwright end-to-end tests (browser download blocked in the build environment), Windows PowerShell execution, 1 GiB and larger runs after the change.

## Two-device test procedure (do this on your devices)
1. Open the deployed app on both devices. Send a 100 MB file each way over the same Wi-Fi router, then over the hotspot. Write down the final speed shown, the chunk size, and the Diagnostics candidate types.
2. Repeat each case three times and keep the median.
3. Compare with the previous version of the app under the same conditions. Report the numbers before drawing any conclusion.

`.\scripts\bench.ps1 -SizesMB 10,100 -Trials 3` runs the loopback benchmark and prints the median of receiver-committed throughput.
