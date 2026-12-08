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
