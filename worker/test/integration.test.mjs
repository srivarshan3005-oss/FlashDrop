import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client, CAND, createSession, ORIGIN, SDP, startWorker } from './harness.mjs';

const servers = [];
const start = async (port, vars) => { const s = await startWorker(port, vars); servers.push(s); return s; };
after(() => servers.forEach((s) => s.stop()));

async function pairUp(url) {
  const { body } = await createSession(url);
  const sender = new Client(url, body.id);
  await sender.opened;
  sender.send({ t: 'auth', role: 'sender', token: body.senderToken });
  const ready = await sender.expect('ready');
  const receiver = new Client(url, body.id);
  await receiver.opened;
  receiver.send({ t: 'auth', role: 'receiver', token: body.joinToken });
  const rReady = await receiver.expect('ready');
  const peerMsg = await sender.expect('peer'); // the sender is told the receiver joined
  return { body, sender, receiver, ready, rReady, peerMsg };
}

describe('signaling worker (real workerd via wrangler dev)', () => {
  let main;
  before(async () => { main = await start(8801, { PENDING_TTL_SECONDS: '4' }); });

  it('health endpoint reports TURN disabled by default', async () => {
    const r = await (await fetch(`${main.url}/v1/health`)).json();
    assert.deepEqual(r, { ok: true, turn: false });
  });

  it('rejects requests with no Origin or a foreign Origin', async () => {
    assert.equal((await createSession(main.url, null)).status, 403);
    assert.equal((await createSession(main.url, 'https://evil.example')).status, 403);
    const pre = await fetch(`${main.url}/v1/sessions`, { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
  });

  it('creates sessions with unguessable 128-bit tokens and a 256-bit id', async () => {
    const a = await createSession(main.url);
    const b = await createSession(main.url);
    assert.equal(a.status, 201);
    assert.match(a.body.id, /^[A-Za-z0-9_-]{43}$/);
    assert.match(a.body.senderToken, /^[A-Za-z0-9_-]{22}$/);
    assert.match(a.body.joinToken, /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(a.body.senderToken, a.body.joinToken);
    assert.notEqual(a.body.id, b.body.id);
    assert.equal(a.headers.get('cache-control'), 'no-store');
  });

  it('forged or unknown session ids are rejected without touching a Durable Object', async () => {
    await assert.rejects(new Client(main.url, 'A'.repeat(43)).opened, (e) => e.status === 404);
    await assert.rejects(new Client(main.url, 'short').opened, (e) => e.status === 404);
  });

  it('full signaling exchange: manifest, offer, accept, answer, ICE both ways', async () => {
    const { sender, receiver, ready, rReady, peerMsg } = await pairUp(main.url);
    assert.equal(ready.t, 'ready');
    assert.ok(rReady.receiverToken);
    assert.deepEqual(peerMsg, { t: 'peer', state: 'joined' });
    const manifest = { t: 'manifest', name: 'Laptop', count: 1, total: 5, files: [{ p: 'a.txt', s: 5, y: 'text/plain' }] };
    sender.send(manifest);
    sender.send({ t: 'offer', sdp: SDP });
    sender.send({ t: 'ice', c: CAND });
    assert.deepEqual(await receiver.expect('manifest'), manifest);
    assert.equal((await receiver.expect('offer')).sdp, SDP);
    assert.deepEqual((await receiver.expect('ice')).c, CAND);
    receiver.send({ t: 'accept' });
    receiver.send({ t: 'answer', sdp: SDP });
    receiver.send({ t: 'ice', c: null });
    await sender.expect('accept');
    assert.equal((await sender.expect('answer')).sdp, SDP);
    assert.equal((await sender.expect('ice')).c, null);
    sender.close(); receiver.close();
  });

  it('enforces direction: a receiver cannot send offers, a sender cannot send answers', async () => {
    const { sender, receiver } = await pairUp(main.url);
    receiver.send({ t: 'offer', sdp: SDP });
    assert.equal((await receiver.expect('error')).code, 'forbidden');
    sender.send({ t: 'answer', sdp: SDP });
    assert.equal((await sender.expect('error')).code, 'forbidden');
    sender.close(); receiver.close();
  });

  it('a scanned QR cannot be replayed: second join with the same token is refused', async () => {
    const { body, rReady, sender, receiver } = await pairUp(main.url);
    const thief = new Client(main.url, body.id);
    await thief.opened;
    thief.send({ t: 'auth', role: 'receiver', token: body.joinToken });
    assert.equal((await thief.expect('error')).code, 'already-used');
    assert.equal(await thief.waitClose(), 4010);
    // the legitimate receiver can still reconnect with its private receiver token
    receiver.close();
    const again = new Client(main.url, body.id);
    await again.opened;
    again.send({ t: 'auth', role: 'receiver', token: rReady.receiverToken });
    assert.equal((await again.expect('ready')).role, 'receiver');
    sender.close(); again.close();
  });

  it('wrong tokens are refused and the socket is closed', async () => {
    const { body } = await createSession(main.url);
    const c = new Client(main.url, body.id);
    await c.opened;
    c.send({ t: 'auth', role: 'sender', token: body.joinToken }); // join token is not a sender token
    assert.equal((await c.expect('error')).code, 'unauthorized');
    assert.equal(await c.waitClose(), 4003);
  });

  it('an unauthenticated socket cannot send or receive anything', async () => {
    const { body } = await createSession(main.url);
    const c = new Client(main.url, body.id);
    await c.opened;
    c.send({ t: 'offer', sdp: SDP });
    assert.equal(await c.waitClose(), 4003);
  });

  it('rejects malformed, oversized, binary and injected messages', async () => {
    const { sender, receiver } = await pairUp(main.url);
    for (const bad of [
      'not json',
      JSON.stringify({ t: 'ice', c: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host\r\na=evil', sdpMid: '0', sdpMLineIndex: 0 } }),
      JSON.stringify({ t: 'offer', sdp: 'x'.repeat(30_000) }),
      JSON.stringify({ t: 'offer', sdp: 'v=0\r\nm=audio 9 RTP/AVP 0\r\n' }),
      JSON.stringify({ t: 'manifest', name: 'x', count: 1, total: 1, files: [{ p: 'a', s: -1, y: '' }] }),
      JSON.stringify({ t: 'launch-missiles' }),
    ]) {
      sender.send(bad);
      assert.equal((await sender.expect('error')).code, 'bad-message', bad.slice(0, 40));
    }
    sender.ws.send(Buffer.from([1, 2, 3]));
    assert.equal((await sender.expect('error')).code, 'bad-message');
    sender.close(); receiver.close();
  });

  it('strips unknown fields and control characters from relayed messages', async () => {
    const { sender, receiver } = await pairUp(main.url);
    sender.send({ t: 'manifest', name: 'Evil\u0000\nName', count: 1, total: 1, files: [{ p: 'a\u202etxt', s: 1, y: 'x', extra: 'smuggled' }], injected: true });
    const m = await receiver.expect('manifest');
    assert.equal(m.name, 'EvilName');
    assert.equal(m.files[0].p, 'atxt');
    assert.equal('injected' in m, false);
    assert.equal('extra' in m.files[0], false);
    sender.close(); receiver.close();
  });

  it('reject is relayed and ends the session; the session cannot be reused', async () => {
    const { body, sender, receiver } = await pairUp(main.url);
    receiver.send({ t: 'reject', reason: 'No thanks' });
    const m = await sender.expect('reject');
    assert.equal(m.reason, 'No thanks');
    await sender.waitClose();
    await assert.rejects(new Client(main.url, body.id).opened, (e) => e.status === 404);
  });

  it('bye ends the session and deletes it', async () => {
    const { body, sender, receiver } = await pairUp(main.url);
    sender.send({ t: 'bye' });
    await receiver.expect('bye');
    await receiver.waitClose();
    await assert.rejects(new Client(main.url, body.id).opened, (e) => e.status === 404);
  });

  it('notifies the other side when its peer disconnects', async () => {
    const { sender, receiver } = await pairUp(main.url);
    receiver.close();
    assert.deepEqual(await sender.expect('peer'), { t: 'peer', state: 'left' });
    sender.close();
  });

  it('sessions that nobody scans expire (alarm closes sockets and deletes state)', async () => {
    const { body } = await createSession(main.url);
    const s = new Client(main.url, body.id);
    await s.opened;
    s.send({ t: 'auth', role: 'sender', token: body.senderToken });
    await s.expect('ready');
    assert.equal(await s.waitClose(12_000), 4001);
    await assert.rejects(new Client(main.url, body.id).opened, (e) => e.status === 404);
  });

  it('TURN is reported disabled when not configured', async () => {
    const { sender, receiver, ready } = await pairUp(main.url);
    assert.equal(ready.turn, false);
    sender.send({ t: 'turn-req' });
    assert.deepEqual(await sender.expect('turn'), { t: 'turn', error: 'disabled' });
    sender.close(); receiver.close();
  });
});

describe('abuse limits', () => {
  it('per-IP session creation is rate limited', async () => {
    const s = await start(8802, { MAX_SESSIONS_PER_IP_PER_10MIN: '3' });
    for (let i = 0; i < 3; i++) assert.equal((await createSession(s.url)).status, 201);
    const r = await createSession(s.url);
    assert.equal(r.status, 429);
    assert.equal(r.body.error, 'rate-limited');
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
  });

  it('a global daily cap protects the free quota', async () => {
    const s = await start(8803, { MAX_SESSIONS_PER_DAY: '2' });
    assert.equal((await createSession(s.url)).status, 201);
    assert.equal((await createSession(s.url)).status, 201);
    const r = await createSession(s.url);
    assert.equal(r.status, 429);
    assert.equal(r.body.error, 'service-busy');
  });
});

describe('TURN credentials (against a local stand-in for the Cloudflare API)', () => {
  const calls = [];
  let mode = 'ok';
  let stub;
  let turnServer;
  before(async () => {
    stub = http.createServer((req, res) => {
      let b = '';
      req.on('data', (d) => (b += d));
      req.on('end', () => {
        calls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b || '{}') });
        if (mode === 'fail') { res.writeHead(500); return res.end('SECRET-UPSTREAM-DETAIL'); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ iceServers: [
          { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
          { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp', 'javascript:alert(1)'], username: 'user-1', credential: 'cred-1' },
        ] }));
      });
    });
    await new Promise((r) => stub.listen(8899, '127.0.0.1', r));
    turnServer = await start(8804, { TURN_KEY_ID: 'key-123', TURN_API_TOKEN: 'super-secret-api-token', TURN_API_BASE: 'http://127.0.0.1:8899', TURN_TTL_SECONDS: '900', MAX_TURN_PER_DAY: '4' });
  });
  after(() => stub.close());

  it('issues short-lived credentials server-side, filters unsafe URLs and never leaks the API token', async () => {
    const { sender, receiver, ready } = await pairUp(turnServer.url);
    assert.equal(ready.turn, true);
    sender.send({ t: 'turn-req' });
    const m = await sender.expect('turn');
    assert.equal(m.ttl, 900);
    const servers = m.iceServers;
    const flat = servers.flatMap((s) => s.urls);
    assert.ok(flat.includes('turn:turn.cloudflare.com:3478?transport=udp'));
    assert.ok(flat.includes('turns:turn.cloudflare.com:443?transport=tcp'));
    assert.ok(!flat.some((u) => /:53(\?|$)/.test(u)), 'port 53 is blocked by browsers and must be removed');
    assert.ok(!flat.some((u) => u.startsWith('javascript:')));
    assert.ok(servers.some((s) => s.username === 'user-1' && s.credential === 'cred-1'));
    assert.ok(!JSON.stringify(m).includes('super-secret-api-token'));
    const call = calls.at(-1);
    assert.equal(call.url, '/v1/turn/keys/key-123/credentials/generate-ice-servers');
    assert.equal(call.auth, 'Bearer super-secret-api-token');
    assert.deepEqual(call.body, { ttl: 900 });
    sender.close(); receiver.close();
  });

  it('caps requests per connection and per day, and hides upstream errors', async () => {
    const { sender, receiver } = await pairUp(turnServer.url);
    for (let i = 0; i < 3; i++) { sender.send({ t: 'turn-req' }); const r = await sender.expect('turn'); assert.ok(r.iceServers || r.error === 'busy'); }
    sender.send({ t: 'turn-req' });
    assert.equal((await sender.expect('turn')).error, 'limit');
    // daily cap is 4 in total: 1 used in previous test + up to 3 here => the next socket is refused
    receiver.send({ t: 'turn-req' });
    assert.equal((await receiver.expect('turn')).error, 'busy');
    sender.close(); receiver.close();
  });

  it('reports a generic failure when the upstream API errors', async () => {
    const s = await start(8805, { TURN_KEY_ID: 'key-123', TURN_API_TOKEN: 'tok', TURN_API_BASE: 'http://127.0.0.1:8899' });
    mode = 'fail';
    const { sender, receiver } = await pairUp(s.url);
    sender.send({ t: 'turn-req' });
    const m = await sender.expect('turn');
    assert.deepEqual(m, { t: 'turn', error: 'failed' });
    assert.ok(!JSON.stringify(m).includes('SECRET-UPSTREAM-DETAIL'));
    mode = 'ok';
    sender.close(); receiver.close();
  });
});
