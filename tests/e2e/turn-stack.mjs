/**
 * Test-only TURN stack, started by Playwright:
 *  - a real TURN server (node-turn, RFC 5766) on 127.0.0.1:3478 that requires a username and password
 *  - a stand-in for Cloudflare's "generate-ice-servers" API on 127.0.0.1:8898 which checks the bearer token
 * The signaling Worker (dev:test) is configured to call this stand-in instead of rtc.live.cloudflare.com.
 * This proves the relay path end to end. It is NOT Cloudflare's TURN service.
 */
import http from 'node:http';
import { createRequire } from 'node:module';
const Turn = createRequire(import.meta.url)('node-turn');

export const API_TOKEN = 'e2e-secret-token';
const turn = new Turn({ authMech: 'long-term', credentials: { relayuser: 'relaypass' }, listeningPort: 3478, listeningIps: ['127.0.0.1'], relayIps: ['127.0.0.1'], debugLevel: 'OFF' });
turn.start();

const calls = [];
http
  .createServer((req, res) => {
    if (req.url === '/health') return res.writeHead(200).end('ok');
    if (req.url === '/calls') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(calls));
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const authorised = req.headers.authorization === `Bearer ${API_TOKEN}`;
      calls.push({ url: req.url, authorised, ttl: JSON.parse(body || '{}').ttl });
      if (!authorised) return res.writeHead(401).end('no');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ iceServers: [{ urls: ['stun:127.0.0.1:3478'] }, { urls: ['turn:127.0.0.1:3478?transport=udp'], username: 'relayuser', credential: 'relaypass' }] }));
    });
  })
  .listen(8898, '127.0.0.1');
