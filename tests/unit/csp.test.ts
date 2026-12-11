import { afterAll, describe, expect, it } from 'vitest';
import { build, createServer } from 'vite';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cspOf = (html: string) => /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
const directive = (csp: string, name: string) => csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + ' ')) ?? '';
const outDir = mkdtempSync(join(tmpdir(), 'fd-csp-'));
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

describe('Content-Security-Policy stays strict in every mode', () => {
  it('production build: styles come from a real .css file, policy has no unsafe-inline / unsafe-eval / nonce', async () => {
    await build({ logLevel: 'silent', build: { outDir, emptyOutDir: true } });
    const html = readFileSync(join(outDir, 'index.html'), 'utf8');
    const csp = cspOf(html);
    expect(csp).not.toBe('');
    expect(csp.split(/[;\\s]+/)).not.toContain("'unsafe-inline'");
    expect(csp.split(/[;\\s]+/)).not.toContain("'unsafe-eval'");
    expect(directive(csp, 'style-src')).toBe("style-src 'self'");
    expect(directive(csp, 'script-src')).toBe("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/nonce-/);
    expect(html).not.toMatch(/<style[\\s>]/i);
    expect(html).not.toMatch(/\\sstyle=/i);
    const href = /<link rel="stylesheet"[^>]*href="([^"]+)"/.exec(html)?.[1];
    expect(href, 'built page links its stylesheet').toBeTruthy();
    expect(href!.startsWith('/FlashDrop/assets/')).toBe(true);
    expect(readdirSync(join(outDir, 'assets')).some((f) => f.endsWith('.css'))).toBe(true);
    const css = readFileSync(join(outDir, href!.replace('/FlashDrop/', '')), 'utf8');
    expect(css.length).toBeGreaterThan(5000);
    expect(css).toContain('--radius');
  }, 60_000);

  it('dev server: Vite-injected <style> elements are allowed by a per-start nonce, never by unsafe-inline', async () => {
    const server = await createServer({ logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' });
    try {
      const raw = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
      const html = await server.transformIndexHtml('/FlashDrop/', raw);
      const csp = cspOf(html);
      const style = directive(csp, 'style-src');
      expect(style).toMatch(/^style-src 'self' 'nonce-[A-Za-z0-9+/=]{16,}'$/);
      expect(csp.split(/[;\\s]+/)).not.toContain("'unsafe-inline'");
      expect(csp.split(/[;\\s]+/)).not.toContain("'unsafe-eval'");
      expect(directive(csp, 'script-src')).toBe("script-src 'self' 'wasm-unsafe-eval'");
      const nonce = /'nonce-([^']+)'/.exec(style)![1];
      expect(html).toContain(`property="csp-nonce" nonce="${nonce}"`);
      const second = await server.transformIndexHtml('/FlashDrop/', raw);
      expect(cspOf(second)).toBe(csp);
    } finally {
      await server.close();
    }
  }, 30_000);

  it('source never builds inline styles through attributes or <style> elements', () => {
    const files = ['src/ui/dom.ts', 'src/ui/components.ts', 'src/ui/screens.ts', 'src/ui/screens2.ts', 'src/ui/windows.ts', 'src/ui/appearance.ts', 'src/main.ts'];
    for (const f of files) {
      const src = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\\/\\*[\\s\\S]*?\\*\\//g, '').replace(/^\\s*\\/\\/.*$/gm, '');
      expect(src, f).not.toMatch(/setAttribute\\(\\s*['"]style['"]/);
      expect(src, f).not.toMatch(/createElement\\(\\s*['"]style['"]/);
      expect(src, f).not.toMatch(/innerHTML|insertAdjacentHTML/);
      expect(src, f).not.toMatch(/\\bstyle=["'`]/);
    }
  });
});
