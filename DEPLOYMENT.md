# Deployment (Windows 11, PowerShell)

Two parts: the **static app** (GitHub Pages, existing workflow) and the **signaling Worker** (Cloudflare, free plan). You perform the steps that need your credentials. Nothing here enables a paid service.

## 0. Prerequisites

- Node.js 22, Git, a GitHub account with push access, a free Cloudflare account.
- Optional: GitHub CLI (`winget install GitHub.cli`).

## 1. Get the changes onto a branch (no force-push, history preserved)

This ZIP is a complete snapshot of the project; it contains no Git history. Nothing in it deploys or pushes anything. Put it on a new branch of your existing clone:

```powershell
cd $HOME\Documents
git clone https://github.com/srivarshan3005-oss/FlashDrop.git   # skip if you already have a clone
cd FlashDrop
git switch main
git pull --ff-only
git switch -c repair/final-release
# Copy the extracted ZIP over the clone, keeping .git:
robocopy "C:\path\to\extracted\FlashDrop" . /E /XD node_modules dist dist-e2e .git .wrangler test-results
git status          # review it; it must not contain .env, tokens or node_modules
git diff --stat
```

`robocopy` exit codes 0-7 mean success. It does not delete files that exist only in your clone, so check `git status` for anything unexpected. Commit and push only when you are satisfied; that step is yours.

## 2. Install and verify locally

```powershell
npm ci
npm ci --prefix worker
npm run typecheck
npm run lint
npm test
npm --prefix worker test
npx playwright install chromium
npm run test:e2e
```

## 3. Deploy the signaling Worker

```powershell
cd worker
npx wrangler login          # browser opens; authorize your Cloudflare account
npx wrangler deploy
```

Wrangler prints the Worker URL, for example `https://flashdrop-signaling.<your-subdomain>.workers.dev`. Check it:

```powershell
curl.exe https://flashdrop-signaling.<your-subdomain>.workers.dev/v1/health
# expected: {"ok":true,"turn":false}
```

If your Pages origin is not `https://srivarshan3005-oss.github.io`, edit `ALLOWED_ORIGINS` in `worker/wrangler.jsonc` first.

## 4. Tell the app where the Worker is (public value, not a secret)

GitHub → repository → Settings → Secrets and variables → Actions → **Variables** → New repository variable:
`VITE_SIGNALING_URL` = the Worker URL above (no trailing slash). Or:

```powershell
gh variable set VITE_SIGNALING_URL --body "https://flashdrop-signaling.<your-subdomain>.workers.dev"
```

The deploy job refuses to publish if this variable is empty, so you cannot ship an app that cannot connect devices.

## 5. Publish

```powershell
cd ..
git push -u origin feature/one-scan-signaling
gh pr create --base main --head feature/one-scan-signaling --title "One-scan pairing with automatic return signaling" --body "See docs/TEST-REPORT.md"
```

Wait for the checks to go green, then merge the pull request (normal merge or squash; do not force-push). The merge to `main` triggers *CI and deploy to GitHub Pages*. Then verify:

```powershell
gh run list --branch main --limit 3
curl.exe -I https://srivarshan3005-oss.github.io/FlashDrop/
```

Open the site and confirm *Settings → About* shows the new version and *Send* produces a QR code.

## 6. Physical-device test (required before you trust cross-network transfers)

Follow the checklist in [TESTING.md](TESTING.md#physical-device-checklist). Do this **before** deciding whether you need TURN.

## 7. TURN (optional; only if step 6 shows it is needed)

Read [worker/README.md](worker/README.md#turn-optional-and-spending-protection) first. In short: create a TURN key in the Cloudflare dashboard, put the key id into `worker/wrangler.jsonc` (`vars.TURN_KEY_ID`), then:

```powershell
cd worker
npx wrangler secret put TURN_API_TOKEN
npx wrangler deploy
curl.exe https://flashdrop-signaling.<your-subdomain>.workers.dev/v1/health    # expect "turn":true
```

To switch TURN off at any time: `npx wrangler secret delete TURN_API_TOKEN`.

## Rollback

Worker: `npx wrangler rollback` (or redeploy an earlier commit). App: revert the merge commit on `main` with `git revert -m 1 <merge-sha>` (a new commit, history preserved).


## Update for multi-receiver lobbies (v0.3): Worker checklist

Nothing here was done for you. `wrangler deploy --dry-run` was run and accepted the bundle and bindings; the migration itself was **never applied** anywhere.

1. **What changes:** a new Durable Object class `LobbyRoom`, a `LOBBY` binding, new routes under `/v1/lobbies`, and migration tag `v2` (`new_sqlite_classes: ["LobbyRoom"]`) after your existing `v1`. Existing `SessionRoom` and `Limiter` classes, their data, and all existing routes are unchanged. SQLite-backed classes are the only kind the Workers Free plan allows, which is what this uses.
2. **Deploy the Worker first, then the app.** `cd worker`, `npx wrangler login` if needed, `npx wrangler deploy --dry-run` (check), then `npx wrangler deploy`. An old Worker with the new app keeps one-to-one transfers working and shows a clear "service does not support several receivers" message; a new Worker with the old app is also fine.
3. **Variables** (optional, in `wrangler.jsonc` `vars`): `LOBBY_TTL_SECONDS` (default 900), `MAX_LOBBY_RECEIVERS` (default 8, maximum 16). Existing `ALLOWED_ORIGINS` already covers lobby requests; no new secret is needed, and TURN settings are untouched.
4. **Free-plan load:** each waiting receiver polls once every 1.5 s for up to 4 minutes (about 160 requests), Creating a lobby and each join request also count against the existing per-IP and daily session limits; the polls do not, but they do count toward Cloudflare's request quota. Plan for that against the 100,000 requests per day free quota.
5. **Rollback:** a Durable Object migration is not something this project tested rolling back. Check Cloudflare's current documentation before using `wrangler rollback` across the `v2` migration; leaving `LobbyRoom` deployed but unused is harmless.
6. Optional variables for Global Direct: none. It uses the same Worker routes as Online mode and never asks for TURN credentials.
