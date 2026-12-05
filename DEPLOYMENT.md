# Deployment (Windows 11, PowerShell)

Two parts: the **static app** (GitHub Pages, existing workflow) and the **signaling Worker** (Cloudflare, free plan). You perform the steps that need your credentials. Nothing here enables a paid service.

## 0. Prerequisites

- Node.js 22, Git, a GitHub account with push access, a free Cloudflare account.
- Optional: GitHub CLI (`winget install GitHub.cli`).

## 1. Get the changes onto a branch (no force-push, history preserved)

The ZIP contains `FlashDrop.bundle`, a Git bundle with the branch `feature/one-scan-signaling` on top of the previous `main`.

```powershell
cd $HOME\Documents
git clone https://github.com/srivarshan3005-oss/FlashDrop.git   # skip if you already have a clone
cd FlashDrop
git fetch C:\path\to\FlashDrop.bundle feature/one-scan-signaling:feature/one-scan-signaling
git switch feature/one-scan-signaling
git log --oneline -5
```

**If `git fetch` says `Repository lacks these prerequisite commits`**: the bundle only contains the new commits and needs the previous `main` (commit `36a8378`) to be in your clone. Your clone's `main` is probably at a different commit. Nothing is lost. Use the `source/` folder instead (no force-push, history kept):

```powershell
cd $HOME\Documents\FlashDrop
git fetch origin
git switch main
git pull --ff-only
git switch -c feature/one-scan-signaling
# Replace the tracked files with the delivered snapshot, keeping .git:
robocopy C:\path\to\FlashDrop-COMPLETE-FINAL\source . /E /XD node_modules dist dist-e2e .git .wrangler test-results
git add -A
git status          # review the list; it must not contain .env, tokens or node_modules
git commit -m "One-scan pairing with automatic return signaling (Cloudflare Worker)"
```

`robocopy` exit codes 0-7 mean success. It does not delete files that exist only in your clone, so check `git status` for anything unexpected before committing.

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
