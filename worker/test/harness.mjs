
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

export const ORIGIN = 'https://flashdrop.test';

/** Start a real `wrangler dev` (workerd) server. Returns { url, stop }. */
export async function startWorker(port, vars = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fd-worker-'));
  const args = [
    'wrangler', 'dev', '--local', '--port', String(port),
    '--ip', '127.0.0.1', '--persist-to', dir, '--log-level', 'warn',
    '--var', `ALLOWED_ORIGINS:${ORIGIN}`
  ];

  for (const [k, v] of Object.entries(vars)) {
    args.push('--var', `${k}:${v}`);
  }

  const isWindows = process.platform === 'win32';
  const command = isWindows ? 'npx.cmd' : 'npx';

  const child = spawn(command, args, {
    detached: !isWindows,
    shell: isWindows,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: dirname(fileURLToPath(import.meta.url)).replace(/[\\/]test$/, '')
  });

  let log = '';
  let spawnError = null;

  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  child.on('error', (error) => {
    spawnError = error;
    log += `\nProcess launch error: ${error.message}`;
  });

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;

  for (;;) {
    try {
      const r = await fetch(`${url}/v1/health`);
      if (r.ok) break;
    } catch {
      // Worker is not ready yet.
    }

    if (spawnError) {
      stopTree(child);
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`Could not launch Wrangler:\n${log}`);
    }

    if (child.exitCode !== null) {
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`Wrangler exited before becoming ready:\n${log}`);
    }

    if (Date.now() > deadline) {
      stopTree(child);
      rmSync(dir, { recursive: true, force: true });
      throw new Error('wrangler dev did not start:\n' + log);
    }

    await new Promise((r) => setTimeout(r, 300));
  }

  return {
    url,
    stop: () => {
      stopTree(child);
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

function stopTree(child) {
  if (!child.pid) return;

  if (process.platform === 'win32') {
    try {
      execFileSync(
        'taskkill',
        ['/pid', String(child.pid), '/T', '/F'],
        { stdio: 'ignore' }
      );
    } catch {
      // Process may already have exited.
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Process may already have exited.
    }
  }
}

export async function createSession(url, origin = ORIGIN) {
  const r = await fetch(`${url}/v1/sessions`, {
    method: 'POST',
    headers: origin ? { Origin: origin } : {}
  });

  return {
    status: r.status,
    body: await r.json().catch(() => null),
    headers: r.headers
  };
}

/** WebSocket client with an awaitable message queue. */
export class Client {
  constructor(url, id, origin = ORIGIN, kind = 'sessions') {
    this.msgs = [];
    this.waiters = [];
    this.closed = null;

    this.ws = new WebSocket(
      `${url.replace('http', 'ws')}/v1/${kind}/${id}/ws`,
      { headers: origin ? { Origin: origin } : {} }
    );

    this.opened = new Promise((res, rej) => {
      this.ws.on('open', res);
      this.ws.on('error', rej);
      this.ws.on('unexpected-response', (_q, r) =>
        rej(Object.assign(new Error('http ' + r.statusCode), {
          status: r.statusCode
        }))
      );
    });

    this.ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      const w = this.waiters.shift();
      if (w) w(m);
      else this.msgs.push(m);
    });

    this.ws.on('close', (code) => {
      this.closed = code;
      this.waiters.splice(0).forEach((w) => w(null));
    });
  }

  send(m) {
    this.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }

  next(ms = 5000) {
    if (this.msgs.length) return Promise.resolve(this.msgs.shift());

    return new Promise((res, rej) => {
      const t = setTimeout(
        () => rej(new Error('timeout waiting for message')),
        ms
      );
      this.waiters.push((m) => {
        clearTimeout(t);
        res(m);
      });
    });
  }

  async expect(type, ms) {
    const m = await this.next(ms);
    if (!m || m.t !== type) {
      throw new Error(`expected ${type}, got ${JSON.stringify(m)}`);
    }
    return m;
  }

  async waitClose(ms = 5000) {
    const t0 = Date.now();

    while (this.closed === null) {
      if (Date.now() - t0 > ms) {
        throw new Error('socket did not close');
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    return this.closed;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // Ignore an already-closed socket.
    }
  }
}

export const SDP =
  'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n';

export const CAND = {
  candidate:
    'candidate:1 1 udp 2113937151 192.168.1.5 54321 typ host',
  sdpMid: '0',
  sdpMLineIndex: 0
};
