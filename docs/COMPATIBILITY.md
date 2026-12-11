# Browser and platform compatibility

**Nothing in this table was tested on a real browser or device by the author of this branch.** "Documented" means the capability is documented as available by the browser vendors as far as the author knows; the app also detects each capability at runtime and falls back. Fill in "Tested by you" yourself.

| Capability | Windows Chrome / Edge | Android Chrome | Desktop Firefox | Safari | Tested by you |
|---|---|---|---|---|---|
| WebRTC data channel (transfer) | documented | documented | documented | documented | |
| Save straight to a chosen file (File System Access) | documented | not available | not available | not available | |
| Private storage writes (OPFS `createWritable`) used by recovery | documented | documented | unconfirmed | unconfirmed | |
| Resume after restart | needs OPFS writes | needs OPFS writes | if OPFS writes exist | if OPFS writes exist | |
| `getDisplayMedia` (share a screen) | documented | generally not available | documented | documented (desktop) | |
| Watch a shared screen | documented | documented | documented | documented | |
| Install as an app (PWA) | documented | documented | limited | limited | |

Not provided: native Android, iOS, Windows, macOS or Linux apps; a TV app (a TV browser may work as a viewer, untested); remote control.

The latest pass added a Playwright share spec and a recovery spec for Chromium only; **neither has been run**. No cell above was verified by any run.
