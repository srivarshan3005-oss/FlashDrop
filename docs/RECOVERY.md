# Resumable transfers (recovery)

Status: implemented and unit-tested against **mocked** storage and a **mocked** channel. **Not tested on a real Windows or Android browser.** Treat it as experimental until you have run the checklist at the end.

## What it does
If the page closes, reloads, or the connection drops while receiving, the part that already arrived can be kept in the browser's private storage (OPFS). After a restart the **Recovery** page lists it. To continue, connect to the sender again and have them send the same files: a new connection is always made, an old one never survives a restart.

## Where it applies
- Browsers with no save dialog (typically Chrome on Android): on by default (`Settings > Resumable receiving > On where this browser has no save dialog`).
- Browsers that can save straight to a chosen file (desktop Chrome and Edge): files go directly to disk and **cannot** resume, unless you choose "On everywhere", which receives into browser storage first and then asks you to save (this temporarily uses extra disk space).
- Browsers without OPFS write support: transfers work as before; nothing is kept.
- Off: nothing is kept, and anything stored is deleted immediately.

## How it works
1. **Storage.** Each file is written as numbered segment files of at most 8 MiB. A segment becomes durable when its writer is closed (every 8 MiB, and when a transfer is suspended). Memory use is one 1 MiB block however large the file is.
2. **Metadata.** Name, relative path, size, type, sender's chosen label, segment lengths and timestamps are kept in `localStorage` (`flashdrop.recovery.v1`). **No file contents and no hashes are stored there.** Every load validates every field; anything malformed is ignored.
3. **Negotiation.** On accepting, the receiver finds stored copies with the same path and size, checks every segment exists with exactly the recorded length (anything after the first bad segment is deleted), and re-reads the stored bytes in 1 MiB blocks to compute their SHA-256. It offers `{file, offset, sha256}` in the optional `accept.resume` field.
4. **Verification by the sender.** The sender hashes the same byte range of its own file. Only offsets whose hash matches are echoed in a `resume-plan`; everything else restarts from zero and the receiver deletes that stored copy. While it works, the sender sends `working` messages so the receiver's 30-second stall timer does not fire.
5. **Continuing.** The sender skips verified bytes and keeps hashing from the same state, so the final SHA-256 still covers the whole file and is still checked. Resumed bytes count as progress but never as speed.
6. **Completed files** stay in storage until you Save and Free them (or 6 hours pass), and can be saved again from Recovery after a restart.

## Compatibility
All new messages are optional. An older sender ignores `accept.resume`; the receiver notices the sender started a file without a plan and deletes the unused copy (tested). An older receiver never offers resume (tested).

## Retention policy
| Data | Kept until |
|---|---|
| Incomplete transfer | 24 hours after last activity, or you delete it, or recovery is turned off |
| Finished file not yet freed | 6 hours after it finished, or you free it |
| Segment files with no record | 6 hours after their transfer started |
Cleanup runs at app start. "Delete stored files now" in Settings and "Delete all stored files" in Recovery remove everything at once. Clearing site data in the browser also removes everything.

## Failure handling (tested with mocks)
Full disk (the exact written prefix is kept, the failed block is not counted), missing or truncated segment (resume from the intact prefix), corrupted segment (the sender's hash check refuses it and the file restarts), different file under the same name and size (restart), hostile resume plan (transfer fails), user cancel (stored data deleted), recovery off (nothing kept), a connection drop while a write is in flight (operations are serialized, nothing lost).

## Limits
- A hard kill (no `pagehide`, e.g. the OS ends the browser) keeps data only up to the last closed segment, so up to 8 MiB can be lost.
- `pagehide` cleanup is best effort; browsers may stop the page before storage finishes.
- Browsers may clear private storage under pressure. Quota is shared with the whole site.
- At most 200 records are kept.
- Large-file memory use of the final Blob (many File parts) on Android Chrome is **unverified**.

## Hardware checklist (NOT RUN)
Android Chrome and Windows Chrome/Edge: (1) receive 1 GB, close the tab at 50 %, reopen, Recovery shows it; (2) reconnect, send the same file, confirm only the rest is sent and the saved file's SHA-256 matches; (3) repeat with the sender's file changed; (4) turn recovery off and confirm Recovery is empty; (5) fill storage and confirm the message; (6) check Settings > site storage shows the space freed after Delete.

## Test evidence (latest revision)
- Unit tests with a **fake OPFS** and a mocked channel: `tests/unit/recovery.test.ts` (48 cases, all passing through the offline stand-in harness, not through real Vitest), `opfs.test.ts`, `sink.test.ts`, plus mutation tests that disable prefix verification, plan validation, record validation, expiry cleanup and deletion (all detected).
- Playwright spec `tests/e2e/recovery.spec.ts` (**written, not run**): interrupt, reload, Recovery screen, resume on a new Local-mode connection with matching hash, changed source file, Delete and Restart, truncated and corrupted stored segments, expired records, recovery off.
- Not tested: real OPFS quota exhaustion, browser kill by the OS, Android Chrome, files over a few hundred MiB in a browser.
- The app's Help text and sender retry notice previously said partial transfers cannot resume; both now describe recovery accurately.

## Sender side (added 2026-12-11)
An unfinished one-to-one send stores paths, sizes and modification times in `localStorage` for 24 hours. Browsers cannot reopen the files, so you reselect them and pair again. The receiver must still hold its partial copy. Skipped bytes are verified by SHA-256 prefix comparison. Not covered: multi-receiver lobby sends. Not browser-tested.

Update: lobby sends now use the same journal (this replaces 'Not covered: multi-receiver lobby sends'). One journal exists per browser, so a newer send replaces it.
