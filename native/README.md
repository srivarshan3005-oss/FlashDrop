# Native companion applications (source only; NOT built, NOT tested)

Update: Android gained a foreground-service and deep-link layer, the desktop shell a navigation guard and single-instance, and `native/ios` was added. See `docs/NATIVE-DESKTOP-LINUX-MACOS-IOS.md`. Everything is still unbuilt.

**Status, stated plainly:** the two projects below are real source code, but **no one has built or run either of them.** The environment they were written in had no network, no `javac`/Gradle/Android SDK and no Rust or Windows. They must not be called working, finished or released until the builds and the checks below pass on a machine that has the tools. Version numbers in the build files are best knowledge and may need updating.

Both projects only host the existing web app (`dist/`) in a native shell; **all transfer logic is unchanged web code** (WebRTC, SHA-256, recovery, pairing). They are not rewrites. Everything stays free and open source (Android SDK, Kotlin, Gradle, Rust, Tauri, WebView2); no paid store account is needed to build or sideload.

## What each adds over the installed PWA
| | Android (`native/android`) | Windows (`native/windows`) |
|---|---|---|
| Starts with no browser | yes | yes (Start menu entry) |
| Works with no network after install | yes (app bundled in the APK) | yes (bundled) |
| Saves received files | to `Downloads/FlashDrop` via MediaStore, **no storage permission** (bridge streams 1 MiB slices; never the whole file in memory) | relies on WebView2's own save dialog (unverified) |
| Camera for QR scanning | asked at runtime, only for the app's own origin | WebView2 asks |
| Screen sharing (view-only) | **not available** (Android WebView has no `getDisplayMedia`); receiving a share may work | unverified in WebView2 |
| Receive shares from Android share sheet (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`) | source present; not compiled or device-tested; currently handed to the next multiple-file chooser | not applicable |
| Remote control of the device | **not implemented** (and not planned in a WebView shell) | **not implemented** |
| Background transfers | **no**: the WebView stops with the app | **no** |

## Build: Android (needs JDK 17, Android SDK 35, Gradle 8.x; all free)
```
npm ci
npm run build                          # produces dist/ (served under /FlashDrop/)
cd native/android
gradle wrapper --gradle-version 8.10.2 # once; creates gradlew
./gradlew assembleDebug                # Windows: .\gradlew.bat assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk   (install: adb install -r <apk>)
```
## Build: Windows (needs Rust, WebView2 runtime (already in Windows 11), Node; all free)
```
npm ci
npx vite build --base=/ --outDir dist-native
cd native/windows/src-tauri
cargo install tauri-cli --version "^2" --locked
cargo tauri icon ../../../public/icon-512.png   # generates icons/ (required once)
cargo tauri build                               # installer: target/release/bundle/nsis/
```
Unsigned installers trigger Windows SmartScreen warnings; code signing certificates are not free.

## What must pass before either may be called complete
1. The build above succeeds with no errors (record the exact output).
2. Android: install on a real phone; pick and send a file; receive a file and find it in Downloads/FlashDrop with the right SHA-256; QR scan works; back button behaves; offline start works. Check a 1 GB receive for memory (the blob bridge is the riskiest part: it depends on the web app keeping the blob URL alive until the bridge has read it).
3. Windows: install; send and receive a file with matching SHA-256; save dialog works; QR scan; offline start.
4. Two-device transfer between the native apps and between native app and browser, in both directions.
Record results in `docs/DEVICE-TEST-PLAN.md`. Until then these are **Implemented as unbuilt source** in `docs/TRACEABILITY.md`.


## Linux / macOS / iOS
See `docs/NATIVE-DESKTOP-LINUX-MACOS-IOS.md`: Linux and macOS are config-only extensions of the Tauri project (unbuilt); iOS is not implemented (needs macOS + Xcode).

## Android share sheet (source only)
Source handles `ACTION_SEND` and `ACTION_SEND_MULTIPLE` by offering received content URIs to the next multiple-file chooser. It is not compiled, unit-tested or device-tested. This is not a complete share-out integration. Not included or verified: sending files out through the Android Sharesheet, native folder sending, retaining incoming shares across process death, or reliable background transfers.
