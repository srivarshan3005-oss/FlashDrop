# FlashDrop signaling Worker

A small Cloudflare Worker + Durable Objects service that lets two FlashDrop devices finish connecting after **one** QR scan. It relays connection metadata only. **It never sees file contents.** Optional: it also hands out short-lived TURN relay credentials.

## What it does

1. The sender's app calls `POST /v1/sessions`. The Worker creates a Durable Object session and returns a 256-bit session id, a sender token and a single-use join token (all from the Workers CSPRNG; only SHA-256 hashes are stored).
2. Both devices open a WebSocket to `/v1/sessions/<id>/ws` and authenticate with their token in the **first message** (never in a URL).
3. The Worker relays validated messages between exactly two roles: `manifest`, `offer`, `answer`, `ice`, `accept`, `reject`, `bye`. Direction is enforced per role, schemas are strict, unknown fields are dropped, frames are capped at 64 KiB, and each socket is capped at 400 messages.
4. The first receiver to present the join token claims the session; the token is then spent (a second device gets `already-used`). The receiver gets its own token for reconnects.
5. A session expires after 5 minutes if nobody scans (`PENDING_TTL_SECONDS`) and 10 minutes after the receiver joins (`CONNECT_TTL_SECONDS`, hard cap `MAX_SESSION_SECONDS` = 30 min). On `bye`, `reject` or expiry all state is deleted.

Session ids come from `newUniqueId()`; `idFromString()` throws for ids this namespace never issued, so guessing ids costs no Durable Object requests.

## What data it sees (and does not)

| Data | Seen by the Worker | Stored |
|---|---|---|
| File contents | **Never** | No |
| File names, sizes, sender device name | Yes, in the manifest the receiver must approve | Only in memory while relaying; not persisted, not logged |
| SDP and ICE candidates (IP addresses, ports, DTLS fingerprint) | Yes | Not persisted, not logged |
| Client IP | Yes (any web service does) | Only a SHA-256 hash, in memory, for rate limiting |
| Tokens | Yes in transit | Only SHA-256 hashes, deleted with the session |

Observability/logging is disabled in `wrangler.jsonc`. Cloudflare itself may keep standard edge logs under its own policies; that is outside this code.

## Limits and prices (checked December 2026; verify before relying on them)

- **Workers Free + Durable Objects:** only SQLite-backed Durable Objects are available on the free plan (this project uses them). The documented free allowance includes **100,000 Durable Object requests per day**; when the free allowance is exhausted, operations fail rather than bill. WebSocket messages count toward requests at a reduced ratio. Other daily limits (rows read/written, duration, storage) also exist: see Cloudflare's Durable Objects pricing and limits pages.
- **What that means here:** a session costs roughly a handful of requests, so thousands of sessions per day fit. `MAX_SESSIONS_PER_DAY` (default 3000) stops the service before the free allowance is used up, and `MAX_SESSIONS_PER_IP_PER_10MIN` (default 20) limits one network.
- **Not unlimited, not permanent.** Cloudflare can change free-plan terms. If the daily cap is hit, users see "free connection service is at its daily limit".
- **Cloudflare TURN (optional):** documented as **1,000 GB per month free, then $0.05 per GB** (egress). I could not find a documented *hard* spending cap, so **do not assume one exists.** See "TURN" below for the protections this code adds and what you should do in your account.

## Configuration

| Name | Kind | Default | Purpose |
|---|---|---|---|
| `ALLOWED_ORIGINS` | var | `https://srivarshan3005-oss.github.io` | Browser origins allowed to call the API. **Change it if your Pages URL differs.** Not a security boundary against non-browser clients. |
| `MAX_SESSIONS_PER_DAY` | var | 3000 | Global daily session cap (protects the free quota). |
| `MAX_SESSIONS_PER_IP_PER_10MIN` | var | 20 | Per-network session creation limit. |
| `PENDING_TTL_SECONDS` / `CONNECT_TTL_SECONDS` / `MAX_SESSION_SECONDS` | var | 300 / 600 / 1800 | Session lifetimes. |
| `TURN_KEY_ID` | var | unset | Cloudflare TURN key id. TURN is off unless this **and** the token are set. |
| `TURN_API_TOKEN` | **secret** | unset | Cloudflare TURN API token. **Never put it in a var, in the frontend or in Git.** |
| `TURN_TTL_SECONDS` | var | 3600 | Lifetime of each issued credential (max 86400). |
| `MAX_TURN_PER_DAY` / `MAX_TURN_PER_IP_PER_HOUR` | var | 2000 / 20 | Credential issuance caps. |
| `ALLOW_NO_ORIGIN` | var | unset | `true` only for local tests with non-browser clients. |

The browser build needs exactly one public value: `VITE_SIGNALING_URL` (this Worker's URL). It is not a secret.

## Deploy (Windows 11 PowerShell)

See [../DEPLOYMENT.md](../DEPLOYMENT.md) for the complete, ordered procedure including the GitHub variable.

```powershell
cd worker
npm ci
npx wrangler login            # opens a browser; you authorize your Cloudflare account
npx wrangler deploy           # prints https://flashdrop-signaling.<your-subdomain>.workers.dev
```

## TURN (optional) and spending protection

STUN and signaling cannot connect every pair of networks (for example mobile data behind carrier-grade NAT). A TURN relay can. It is **optional** and **off by default**. Nothing below is enabled unless you do it.

What this code does to limit risk:
- TURN is off unless both `TURN_KEY_ID` and `TURN_API_TOKEN` are set.
- Credentials are requested only **after** a receiver has joined (sender) or accepted (receiver), never when a QR is merely shown.
- Each credential lives `TURN_TTL_SECONDS` (default 1 hour). The Cloudflare API token never leaves the Worker; the browser only receives the temporary username/password.
- Per-connection limit (3 requests), per-network limit and a global daily cap (`MAX_TURN_PER_DAY`).
- The relay only carries DTLS-encrypted WebRTC traffic; FlashDrop stores nothing there. Direct routes are always preferred; the relay is used only when no direct route works (verified in the e2e suite).

What this code **cannot** do: cap relayed *bytes*. A large file sent through the relay uses relay egress. To protect yourself:
1. Keep your Cloudflare account on the free plan **without a payment method** if you want a hard guarantee that nothing can be charged. (If Cloudflare requires a payment method to create a TURN key, do not proceed without deciding that consciously.)
2. In the Cloudflare dashboard, configure usage/billing notifications if available for your plan.
3. Check TURN usage in the dashboard periodically; you can revoke the key or delete the secret (`npx wrangler secret delete TURN_API_TOKEN`) at any time to switch TURN off immediately.

Enable (only when you decide to): create a TURN key in the Cloudflare dashboard (Realtime → TURN; menu names may change), put the key id in `wrangler.jsonc` `vars.TURN_KEY_ID`, then:

```powershell
npx wrangler secret put TURN_API_TOKEN     # paste the token when prompted; it is stored encrypted by Cloudflare
npx wrangler deploy
```

## Local development and tests

```powershell
npm ci
npm run dev        # http://127.0.0.1:8787 (allows the Vite dev server origins)
npm test           # 21 integration tests against real workerd (wrangler dev); no Cloudflare account needed
```

## Known limitations

- A relay (TURN) is not available until you configure it; without it some network pairs cannot connect (see [../docs/NETWORK-COMPATIBILITY.md](../docs/NETWORK-COMPATIBILITY.md)).
- Signaling stays open during a transfer only for ICE restart; sessions are deleted after the first transfer finishes, 10 minutes after join at the latest. An ICE restart after that is not possible, and the app then reports the connection as lost.
- The per-IP rate limit state is in memory and may reset if the Limiter object is evicted. The daily counters are persisted.
- Cloudflare's free-plan terms and prices can change.

## Six-digit pairing codes
`POST /v1/codes` (sender, needs lobby sender and join tokens) and `POST /v1/codes/redeem` (receiver). Backed by the `CodeDirectory` Durable Object, added by migration `v3` (adds one class, changes nothing existing). Rules and limits: `../docs/PAIRING-CODES.md`. Logic tests: `npm run test:codes`.
