# Troubleshooting

See also the in-app Help page.

- **Connection times out / fails:** same Wi-Fi or hotspot; enable "Use public STUN servers" on both devices; some networks block P2P entirely (no relay is available).
- **Code damaged/expired:** codes last 10 minutes; copy them completely; try the QR.
- **QR will not scan:** Enlarge QR, raise brightness; camera needs permission and https (or localhost).
- **Large file refused on phone:** non-Chromium browsers cannot stream to disk. Use Chrome/Edge on a computer to receive.
- **Dev: Playwright cannot find a browser:** `npx playwright install chromium`.
- **Dev: stale offline version:** DevTools → Application → Service Workers → Unregister, then hard reload.
