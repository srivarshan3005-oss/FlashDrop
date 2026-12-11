# Free deployment (Windows PowerShell)

## Static app: GitHub Pages

The existing public repository is:

https://github.com/srivarshan3005-oss/FlashDrop

The intended public application URL is:

https://srivarshan3005-oss.github.io/FlashDrop/

GitHub Pages + GitHub Actions publish the static PWA for this public repository without a paid host, domain, subscription, or API key.

From the project folder, after installing Node.js 22.12+ and Git:

```powershell
.\scripts\setup.ps1
.\scripts\build.ps1
.\scripts\publish.ps1
```

The publisher clones the existing `main` branch, overlays the source while preserving Git history, checks for tracked secret files, commits and pushes normally. It never force-pushes. Git Credential Manager may open a browser for sign-in.

One-time Pages setting:

1. Open https://github.com/srivarshan3005-oss/FlashDrop/settings/pages
2. Under **Build and deployment**, select **GitHub Actions** as the source.
3. Open https://github.com/srivarshan3005-oss/FlashDrop/actions and wait for **Publish FlashDrop to GitHub Pages (free)** to finish successfully.

The `pages.yml` workflow builds the static PWA without requiring `VITE_SIGNALING_URL`. `tests.yml` runs lint and unit tests separately; it does not block the static deployment. `ci-full.yml` is manual-only.

## What works without any hosted service?

- The public website and static PWA shell.
- Local mode using manual offer/reply codes between devices that can reach each other on the same local network.
- Offline app-shell startup after the first successful load (browser storage permitting).

## Optional signaling service (not needed for the requested free static publish)

Online / Global Direct QR sessions and multi-receiver lobbies require the optional Cloudflare Worker. Without it, the app reports that signaling is not configured; it does not silently fall back to an insecure connection.

If you later choose to operate the Worker, follow `worker/README.md` and check Cloudflare's current Free-plan limits and terms before deploying. No Worker, TURN relay, or cloud storage is mandatory for the GitHub Pages deployment described above. This release does not promise cross-network transfers without a signaling service.

## Rollback

Use GitHub's normal revert workflow or `git revert` on the commit created by the publisher. Do not force-push.
