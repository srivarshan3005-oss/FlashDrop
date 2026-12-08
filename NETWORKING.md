# Networking

| Mode | Signaling | STUN | Relay | Needs internet | Receivers |
|---|---|---|---|---|---|
| Online (existing) | Cloudflare Worker | optional | only if the operator enabled TURN | yes | 1 or many |
| Global Direct | Cloudflare Worker | yes | never | yes | 1 or many |
| Local | none (two codes) | none | never | no | 1 |

## Online
Unchanged: one scan, return signaling through the Worker, direct if possible, optional operator-provided TURN.

## Global Direct
See [GLOBAL-DIRECT-MODE.md](GLOBAL-DIRECT-MODE.md).

## Local
The sender shows a code (a compressed SDP offer with all gathered local candidates), the receiver pastes or scans it and shows a reply code, the sender enters that. No STUN, so only local-network candidates exist; relay candidates are stripped from anything pasted. Codes are validated (prefix, size, decompression limit, SDP shape, DTLS fingerprint). Works only if the devices can reach each other: guest Wi-Fi with client isolation blocks it, and browsers that hide local addresses behind mDNS names need working mDNS on the LAN. Not verified on real LANs or phones.

## Several receivers
One lobby QR (`#/lobby/...`, multi-use token, hard cap of 8 receivers by default, 15 minutes). A receiver asks to join with its device name; the sender approves each; approval makes the Worker create an ordinary single-use two-party session for that receiver, so each connection is independent. All sessions share one DTLS certificate on the sender so the single QR fingerprint pins every connection (browsers that cannot generate a certificate cannot use this mode). The lobby carries only join requests and decisions.

## Message size
A DataChannel refuses messages above its negotiated maximum (`sctp.maxMessageSize`; 65,536 in werift, usually 262,144 in browsers). The sender caps chunks to it, and if a send is still refused it splits the message and lowers the limit. This bug was found by the benchmark and is covered by `maxmessage.test.ts`.

## What was tested

Everything above was exercised on one machine over loopback (two Chromium contexts or werift peers, a real local Worker, a local TURN server). Global Direct's refusal to relay was checked by blocking direct paths while a relay was available: the connection failed honestly and made no TURN request. Real separate networks, NATs, carrier-grade NAT, guest-Wi-Fi isolation and phones were not tested.
