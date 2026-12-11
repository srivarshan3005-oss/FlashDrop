# Native companion applications

**Status: source written, never built, never run.** `native/android` (Kotlin WebView shell) and `native/windows` (Tauri v2 / WebView2 shell) exist as real source code, with exact build steps and acceptance criteria in [../native/README.md](../native/README.md). **Neither has been compiled or tested**, because the environment had no network, no `javac`/Gradle/Android SDK, no Rust and no Windows. Neither may be called working, finished or released. FlashDrop itself is still a PWA; a PWA is not a native app.

## Why they are thin shells
All transfer logic is web code with its own tests. The native layer adds only what a browser cannot: a launcher/start-menu app, bundled offline assets, and (Android) saving files to `Downloads/FlashDrop` without a storage permission. Rewriting the transfer engine natively would be a second code base to verify and was not attempted.

## Other platforms
iOS and macOS need a Mac and Xcode (and the App Store needs a paid account), Linux needs a Linux build host; none of these exists in the repository. Remote control of a device is not implemented anywhere and is impossible from a web page.

## Known limits of the shells (by design or unverified)
Android WebView has no screen capture, so it cannot *share* its screen; background transfers stop with the app; there is no share-sheet entry. The Android download bridge assumes the web app keeps a received file's blob URL alive long enough for the native side to read it (it does until the screen is closed, by reading `src/ui/components.ts`), which is unproven in a real WebView. WebView2 behaviour for the save dialog, camera and screen capture is unverified.
