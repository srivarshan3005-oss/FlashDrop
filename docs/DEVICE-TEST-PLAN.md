# Real-device validation plan (Windows 11 laptop and Android phone)

Status of everything below: **NOT RUN.** This is a checklist for you to execute. Do not report a result from it that you did not measure.

## A. Windows 11 commands (run in PowerShell, in the extracted `FlashDrop` folder)

Run once in Windows PowerShell 5.1 (`powershell`) and once in PowerShell 7 (`pwsh`), in a path that contains a space (for example `C:\Users\you\My Projects\FlashDrop`). No administrator rights are needed and nothing changes outside the project folder.

```powershell
$PSVersionTable.PSVersion
.\scripts\check-environment.ps1; "exit=$LASTEXITCODE"
.\scripts\verify-windows.ps1 -E2E; "exit=$LASTEXITCODE"      # installs with npm ci, runs every check, writes verify-output\report.txt
```

If scripts are blocked by execution policy, run for that one process only: `powershell -ExecutionPolicy Bypass -File .\scripts\verify-windows.ps1` (do not change the system policy), or run the `npm` commands inside the script by hand.

Port-conflict check: start `.\scripts\run.ps1` in one window, run it again in a second, and record the message and exit code.

Send me `verify-output\report.txt` (and any `*.log` of a failed step). Record: PowerShell version, Node/npm versions, each exit code, test counts, and failure text verbatim.

## B. Transfer matrix

Use both directions (laptop to phone, phone to laptop) in each setting:

| Setting | Notes |
|---|---|
| Same Wi-Fi router | Local mode first (needs no signaling, no internet needed once the page is loaded), then Global Direct and Online if you configured a Worker |
| Mobile hotspot (laptop joins phone hotspot, and the reverse) | Note any "isolation" behaviour |
| Local offline | Turn off internet at the router after loading the app; pair with two codes |
| Online with optional signaling | Only if `VITE_SIGNALING_URL` is set; record whether the path was direct or relayed |

File sizes: 100 MB, 1 GB, and a larger file your free disk allows. Make test files with `fsutil file createnew C:\temp\t100mb.bin 104857600` (random content is better: `[IO.File]::WriteAllBytes` with random bytes).

**Integrity:** compare `Get-FileHash -Algorithm SHA256 <file>` on the source and the received copy. On Android use the app's own SHA-256 display and compare the string to the laptop's.

**Throughput:** at least **three runs per comparable test**; report the **median**. Never compare runs that differ in direction, network, file size or candidate type. Do not claim an improvement without a comparable before/after.

Record for every run: device model, OS, browser and version, network type, file size, direction, candidate type (host / srflx / relay, from Diagnostics), mode, duration, throughput, SHA-256 match, errors.

| # | Device pair | Network | Mode | Size | Direction | Candidate | Run 1 | Run 2 | Run 3 | Median | SHA match | Errors |
|---|---|---|---|---|---|---|---|---|---|---|---|---|

## B2. Pairing security

Six-digit-only lobby pairing is intentionally disabled until audited PAKE is implemented and verified. Do not test or rely on the Worker code-book routes as a user pairing feature.

1. Laptop: Send, choose a file, create the QR code.
2. Phone: Receive, scan the QR once or paste the complete QR pairing link.
3. Confirm the sender's approval is required and the receiver sees the file manifest before accepting.
4. Confirm the connection reports the actual secure state; a failed QR-key handshake must not fall back to cleartext.

## B3. Native shells (only after they build; see native/README.md)
Repeat section B between the Android app, the Windows app and a browser, both directions, record SHA-256 and where the received file landed (Android: Downloads/FlashDrop).

## C. Recovery

1. Android Chrome: receive 1 GB, close the tab at about 50 %, reopen, check the Recovery page lists it.
2. Reconnect, send the same file, confirm only the remainder is sent and the SHA-256 matches.
3. Repeat with the sender's file modified (must restart from zero).
4. Kill the browser from the OS task switcher (hard kill); note how much was kept (up to 8 MiB may be lost).
5. Windows Chrome/Edge: default (streams to disk, no resume) versus Settings > "On everywhere".
6. Turn recovery off: Recovery must be empty and storage freed.
7. Fill storage to near full and receive: expect a clear error, not a corrupt file.
8. Check Settings > site storage shows space freed after Delete.

## D. Screen sharing

Windows Chrome/Edge sharing to Android Chrome on one Wi-Fi: picker appears only after your click; cancelling the picker captures nothing; browser's own Stop ends the share on both sides; closing the viewer stops the sender; navigating away stops it; no audio is sent; stats update. Confirm there is no remote control (there is none by design).

## E. Browser and storage support

Note for each of Chrome, Edge, Firefox, Android Chrome and any iOS Safari you try: OPFS write support, File System Access save dialog, `getDisplayMedia`, install prompt. Fill the matrix in [COMPATIBILITY.md](COMPATIBILITY.md) only with what you observed.
