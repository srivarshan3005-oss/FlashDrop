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

describe('multi-receiver lobby (one QR, each receiver approved individually)', () => {
  let lw;
  before(async () => { lw = await start(8812, { MAX_LOBBY_RECEIVERS: '2', LOBBY_TTL_SECONDS: '8', MAX_SESSIONS_PER_IP_PER_10MIN: '1000' }); });
  const post = async (path, body) => {
    const r = await fetch(`${lw.url}${path}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const openLobby = async () => {
    const { status, body } = await post('/v1/lobbies');
    assert.equal(status, 201);
    const sender = new Client(lw.url, body.id, ORIGIN, 'lobbies');
    await sender.opened;
    sender.send({ t: 'auth', token: body.senderToken });
    assert.equal((await sender.expect('ready')).max, 2);
    return { body, sender };
  };

  it('creates lobbies with a 256-bit id, 128-bit tokens and a receiver cap', async () => {
    const { body, sender } = await openLobby();
    assert.match(body.id, /^[A-Za-z0-9_-]{43}$/);
    assert.match(body.senderToken, /^[A-Za-z0-9_-]{22}$/);
    assert.match(body.joinToken, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(body.max, 2);
    sender.close();
  });

  it('claim -> sender approves -> receiver gets its own session and both sides can signal', async () => {
    const { body, sender } = await openLobby();
    const c = await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: 'Phone\u0007 A' });
    assert.equal(c.status, 201);
    const req = await sender.expect('claim');
    assert.equal(req.name, 'Phone A');
    assert.equal(req.claimId, c.body.claimId);
    assert.equal((await post(`/v1/lobbies/${body.id}/claims/${c.body.claimId}/poll`, { pollToken: c.body.pollToken })).body.status, 'pending');
    sender.send({ t: 'approve', claimId: req.claimId });
    const slot = await sender.expect('slot');
    assert.match(slot.ticket.id, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(!('joinToken' in slot.ticket), 'the sender never receives the receiver join token');
    const polled = await post(`/v1/lobbies/${body.id}/claims/${c.body.claimId}/poll`, { pollToken: c.body.pollToken });
    assert.equal(polled.body.status, 'approved');
    assert.equal(polled.body.sessionId, slot.ticket.id);
    const s = new Client(lw.url, slot.ticket.id);
    await s.opened;
    s.send({ t: 'auth', role: 'sender', token: slot.ticket.senderToken });
    await s.expect('ready');
    const r = new Client(lw.url, polled.body.sessionId);
    await r.opened;
    r.send({ t: 'auth', role: 'receiver', token: polled.body.joinToken });
    await r.expect('ready');
    await s.expect('peer');
    s.send({ t: 'offer', sdp: SDP });
    assert.equal((await r.expect('offer')).sdp, SDP);
    s.close(); r.close(); sender.close();
  });

  it('every receiver gets a different session; rejected receivers get nothing', async () => {
    const { body, sender } = await openLobby();
    const a = (await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: 'A' })).body;
    const b = (await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: 'B' })).body;
    await sender.expect('claim'); await sender.expect('claim');
    sender.send({ t: 'approve', claimId: a.claimId });
    sender.send({ t: 'reject', claimId: b.claimId });
    await sender.expect('slot');
    await new Promise((r) => setTimeout(r, 200));
    const pa = (await post(`/v1/lobbies/${body.id}/claims/${a.claimId}/poll`, { pollToken: a.pollToken })).body;
    const pb = (await post(`/v1/lobbies/${body.id}/claims/${b.claimId}/poll`, { pollToken: b.pollToken })).body;
    assert.equal(pa.status, 'approved');
    assert.deepEqual(pb, { status: 'rejected' });
    sender.close();
  });

  it('refuses oversized request bodies without reading them all (declared and streamed)', async () => {
    // The limit is 2000 bytes. Every oversized body below is a syntactically valid claim with the correct join token,
    // so a 413 can only come from the size limit; if the Worker buffered and parsed it, a claim would be created.
    const { body, sender } = await openLobby();
    const path = `/v1/lobbies/${body.id}/claims`;
    const headers = { Origin: ORIGIN, 'Content-Type': 'application/json' };
    const oversized = JSON.stringify({ token: body.joinToken, name: 'x'.repeat(5000) });
    assert.ok(Buffer.byteLength(oversized) > 2000);

    // 1. Declared length: Content-Length is over the limit, so it is refused before any of the body is read.
    const declared = await fetch(`${lw.url}${path}`, { method: 'POST', headers, body: oversized });
    assert.equal(declared.status, 413);
    assert.deepEqual(await declared.json(), { error: 'too-large' });

    // Streamed requests use chunked encoding and have no Content-Length. They go through node:http, which sends this small
    // body in one write. With fetch() the body arrives across several event-loop turns, and the Worker's refusal (it stops
    // reading and answers 413) can race with the local dev proxy that is still forwarding the rest. The proxy then replies
    // 500 "Network connection lost" or resets the socket, and the client never sees the 413. That is a transport race, not a
    // limit failure. Over 1500 consecutive runs of each shape below produced 413 {"error":"too-large"} every time.
    const streamed = (end) => new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: new URL(lw.url).port, path, method: 'POST', agent: false,
        headers: { ...headers, 'Transfer-Encoding': 'chunked' }
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (text += d));
        res.on('error', reject);
        res.on('end', () => {
          req.destroy();
          resolve({ status: res.statusCode, text });
        });
      });
      req.on('error', reject);
      req.setTimeout(8000, () => req.destroy(new Error('no response within 8 s')));
      req.write(oversized);
      if (end) req.end();
    });

    // 2. Streamed, complete body (no Content-Length): cut off once it passes the limit.
    const complete = await streamed(true);
    assert.equal(complete.status, 413);
    assert.deepEqual(JSON.parse(complete.text), { error: 'too-large' });

    // 3. Streamed and never finished: the Worker answers 413 while the client is still holding the body open, so an endless
    //    body cannot make it wait for, or buffer, all of it.
    const openEnded = await streamed(false);
    assert.equal(openEnded.status, 413);
    assert.deepEqual(JSON.parse(openEnded.text), { error: 'too-large' });

    // 4. None of the oversized requests created a claim: the first claim the sender sees is the normal one sent next.
    const ok = await fetch(`${lw.url}${path}`, { method: 'POST', headers, body: JSON.stringify({ token: body.joinToken, name: 'Normal' }) });
    assert.equal(ok.status, 201);
    const first = await sender.expect('claim');
    assert.equal(first.name, 'Normal');
    assert.equal(first.claimId, (await ok.json()).claimId);
    sender.close();
  });

  it('refuses wrong tokens and foreign poll tokens', async () => {
    const { body, sender } = await openLobby();
    assert.equal((await post(`/v1/lobbies/${body.id}/claims`, { token: 'x'.repeat(22), name: 'Evil' })).status, 403);
    const c = (await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: 'A' })).body;
    assert.equal((await post(`/v1/lobbies/${body.id}/claims/${c.claimId}/poll`, { pollToken: 'y'.repeat(22) })).status, 404);
    const bad = new Client(lw.url, body.id, ORIGIN, 'lobbies');
    await bad.opened;
    bad.send({ t: 'auth', token: body.joinToken }); // the join token is not the sender token
    assert.equal((await bad.expect('error')).code, 'unauthorized');
    sender.close();
  });

  it('a lobby stops admitting receivers at its cap', async () => {
    const { body, sender } = await openLobby();
    for (const n of ['A', 'B']) {
      const c = (await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: n })).body;
      const req = await sender.expect('claim');
      assert.equal(req.claimId, c.claimId);
      sender.send({ t: 'approve', claimId: req.claimId });
      await sender.expect('slot');
    }
    const third = await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: 'C' });
    assert.equal(third.status, 409);
    assert.equal(third.body.error, 'full');
    sender.close();
  });

  it('delivers requests that arrived before the sender connected, and expires with the lobby', async () => {
    const { status, body } = await post('/v1/lobbies');
    assert.equal(status, 201);
    await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: 'Early' });
    const sender = new Client(lw.url, body.id, ORIGIN, 'lobbies');
    await sender.opened;
    sender.send({ t: 'auth', token: body.senderToken });
    await sender.expect('ready');
    assert.equal((await sender.expect('claim')).name, 'Early');
    await new Promise((r) => setTimeout(r, 9000));
    assert.equal((await post(`/v1/lobbies/${body.id}/claims`, { token: body.joinToken, name: 'Late' })).status, 404);
  });
});

describe('six-digit pairing codes (real workerd)', () => {
  let cw;
  before(async () => { cw = await start(8813, { LOBBY_TTL_SECONDS: '60', MAX_SESSIONS_PER_IP_PER_10MIN: '1000', ENABLE_CODE_ROUTES: 'true' }); });
  const post = async (path, body, origin = ORIGIN) => {
    const r = await fetch(`${cw.url}${path}`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
  };
  const FP = 'F'.repeat(43);
  const lobby = async () => (await post('/v1/lobbies')).body;
  const mk = async (l, over = {}) => post('/v1/codes', { lobbyId: l.id, senderToken: l.senderToken, joinToken: l.joinToken, fp: FP, ...over });

  it('creates a six-digit code for the lobby owner and redeems it exactly once', async () => {
    const l = await lobby();
    const c = await mk(l, { direct: true });
    assert.equal(c.status, 201);
    assert.match(c.body.code, /^\d{6}$/);
    assert.ok(c.body.ttlMs > 0 && c.body.ttlMs <= 300_000);
    const r = await post('/v1/codes/redeem', { code: c.body.code });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { lobbyId: l.id, joinToken: l.joinToken, fp: FP, direct: true });
    assert.equal((await post('/v1/codes/redeem', { code: c.body.code })).status, 404);
  });

  it('refuses to make a code without both secrets, and for foreign origins', async () => {
    const l = await lobby(); const other = await lobby();
    assert.equal((await mk(l, { senderToken: other.senderToken })).status, 403);
    assert.equal((await mk(l, { joinToken: other.joinToken })).status, 403);
    assert.equal((await mk(l, { senderToken: 'short' })).status, 400);
    assert.equal((await mk(l, { fp: 'nope' })).status, 400);
    assert.equal((await post('/v1/codes', { lobbyId: l.id, senderToken: l.senderToken, joinToken: l.joinToken, fp: FP }, 'https://evil.example')).status, 403);
    assert.equal((await post('/v1/codes/redeem', { code: '123456' }, 'https://evil.example')).status, 403);
  });

  it('a new code replaces the previous one for the same lobby', async () => {
    const l = await lobby();
    const a = await mk(l); const b = await mk(l);
    assert.equal((await post('/v1/codes/redeem', { code: a.body.code })).status, 404);
    assert.equal((await post('/v1/codes/redeem', { code: b.body.code })).status, 200);
  });

  it('redeeming never reveals whether a code existed, and malformed input is just a failed guess', async () => {
    const x = await post('/v1/codes/redeem', { code: '000000' });
    const y = await post('/v1/codes/redeem', { code: 'abcdef' });
    const z = await post('/v1/codes/redeem', {});
    for (const r of [x, y, z]) { assert.equal(r.status, 404); assert.deepEqual(r.body, { error: 'not-found' }); }
  });

  it('locks a client out after repeated wrong guesses, even for the right code', async () => {
    const l = await lobby();
    const c = await mk(l);
    let last;
    for (let i = 0; i < 12; i++) last = await post('/v1/codes/redeem', { code: i % 2 ? '000000' : '999999' });
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
    assert.equal((await post('/v1/codes/redeem', { code: c.body.code })).status, 429);
  });
});
