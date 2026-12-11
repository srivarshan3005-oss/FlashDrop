# Native app status: what is source, what is built

**Nothing in `native/` has been compiled or run.** The environment that wrote it had no Rust, Xcode, Android SDK or Windows, and the
download hosts for them were blocked. "Implemented source" means the code exists and was written to compile; expect a few compiler
fixes on first build. The web side (everything under `src/`, `worker/`) is tested.

## Native file saving (shared design)
`src/core/native-fs.ts` provides the browser File System Access functions (`showSaveFilePicker`, `showDirectoryPicker`) on top of
the operating system's own dialogs, so the existing receive code (single file, folder tree, never overwrite, streaming writes)
runs unchanged. The page only gets integer handles for locations the user picked; it never sees a path. Tested with an in-memory
shell through the real `createFileSink` / `createDirectorySink` (`tests/unit/native-fs.test.ts`, 8 tests). The three native
counterparts below are untested source.

| Platform | Source | How |
|---|---|---|
| Windows/Linux/macOS (Tauri) | `native/windows/src-tauri/src/fs.rs` | OS save/folder dialog (`tauri-plugin-dialog`), raw bytes in the IPC body, `.flashdrop-part` then rename, path validation + 3 Rust unit tests |
| Android | `NativeFs.kt` | Storage Access Framework: `CreateDocument`, `OpenDocumentTree`, streams into the picked document, `DocumentFile`; segment validation shared with `NativeLogic` |
| iOS | `native/ios/FlashDrop/WebHost.swift` (`IosFs`) | Files folder picker (security-scoped), writes `.flashdrop-part` then renames, never overwrites |

## Desktop (Windows, Linux, macOS): one Tauri v2 project, `native/windows/src-tauri`
- Window created in code with a navigation guard (only the bundled app loads; http(s) links open in the default browser), single
  instance, only the file commands in `fs.rs` are exposed to the page.
- Bundles: NSIS per-user installer; `.deb` + AppImage (`tauri.linux.conf.json`); `.app` + `.dmg` (`tauri.macos.conf.json`, camera text in `Info.plist`).
- Not done: signing/notarization (needs paid certificates); Linux needs `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `build-essential`.
  Folders chosen by the user may contain symlinks that point elsewhere; they are followed.

## Android: `native/android`
Foreground service + notification while a transfer runs, links to the public web app open the bundled copy, SAF saving (above),
JVM unit tests (`./gradlew testDebugUnitTest`). Not done: share-sheet receive (the web page cannot be handed files by the shell),
folder *sending* (Android WebView cannot give folder contents to `<input webkitdirectory>`), screen sharing. If the app is destroyed
mid-transfer the unfinished SAF file is deleted rather than left looking complete (the web layer's own resume store is separate).
Network loss and reconnection are handled by the web recovery code.

## iOS: `native/ios` (needs a Mac with Xcode; XcodeGen spec included)
The bundle is served from a loopback-only HTTP server (`http://127.0.0.1:<port>`), not a custom URL scheme, so the page is a secure
context for camera and WebCrypto. **Still to confirm on a device:** that WKWebView treats it that way (it should for loopback), and
security-scoped folder access. iOS suspends apps in the background, so transfers pause. File *sending* uses the system Files picker via
`<input type=file>`. Free Apple ID sideloading works (7-day signing); the App Store needs the paid program (outside the Rs 0 budget).
