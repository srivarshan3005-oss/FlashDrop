# Network compatibility report

**Read this first:** the rows below are *expectations from how WebRTC works*, not measurements on real networks. The only automated network conditions tested are loopback (direct) and a local TURN server (relay). No real Windows ↔ Android test across separate internet connections has been performed by the author of this change. See [TEST-REPORT.md](TEST-REPORT.md).

| Scenario | Direct (STUN only) | With TURN configured |
|---|---|---|
| Same Wi-Fi / LAN | Expected to work (host candidates) | Same |
| Two home broadband networks, ordinary NAT | Usually works via server-reflexive candidates | Works; relay only if needed |
| Laptop on broadband, phone on mobile data | **Uncertain.** Many mobile carriers use carrier-grade NAT; direct often fails. May work if both sides have IPv6 (all candidates, including IPv6, are now kept) | Expected to work via relay |
| Either side behind symmetric NAT | Direct fails | Relay needed |
| Network blocks UDP (some offices/schools) | Fails | Cloudflare TURN also offers TLS (TCP) endpoints, which pass such networks more often; not verified here |
| Network blocks everything except web browsing to a few sites | Fails | May fail |
| Browser with hidden local IPs (mDNS) on separate networks | Not an issue: server-reflexive/relay candidates are used | Same |

If no route works, FlashDrop shows a clear message after 45 s. It never reports success without a verified transfer.

TURN free allowance (documented): 1,000 GB/month, then $0.05/GB. Not unlimited. Relayed transfers use it. See [../worker/README.md](../worker/README.md) for protections and what they cannot do.
