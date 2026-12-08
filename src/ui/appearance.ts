/**
 * Appearance: layouts, colours, fonts and effects. Pure data + validation here; applying it only sets a data attribute
 * and CSS custom properties through the CSSOM (the page's CSP forbids inline style attributes in markup).
 */
export type LayoutId = 'glass' | 'minimal' | 'aurora' | 'crystal' | 'workspace' | 'tech';
export type FontId = 'bricolage' | 'inter' | 'manrope' | 'space' | 'fraunces' | 'mono';

export const LAYOUTS: { id: LayoutId; name: string; blurb: string; scheme?: 'light' | 'dark' }[] = [
  { id: 'glass', name: 'Luxury Glass', blurb: 'Layered frosted panels, floating side rail, soft depth.' },
  { id: 'minimal', name: 'Minimal Studio', blurb: 'One calm column, top navigation, almost no chrome.' },
  { id: 'aurora', name: 'Aurora Dark', blurb: 'Deep night palette with a slow-moving aurora backdrop.', scheme: 'dark' },
  { id: 'crystal', name: 'Crystal Light', blurb: 'Bright and airy, with a floating bottom dock.', scheme: 'light' },
  { id: 'workspace', name: 'Professional Workspace', blurb: 'Dense two-pane layout with a live inspector on the right.' },
  { id: 'tech', name: 'Futuristic Technology', blurb: 'HUD bar, monospaced accents, grid backdrop, cut corners.', scheme: 'dark' },
];

export const FONTS: Record<FontId, { name: string; stack: string }> = {
  bricolage: { name: 'Bricolage Grotesque', stack: "'Bricolage Grotesque Variable', system-ui, sans-serif" },
  inter: { name: 'Inter', stack: "'FD Inter', system-ui, sans-serif" },
  manrope: { name: 'Manrope', stack: "'FD Manrope', system-ui, sans-serif" },
  space: { name: 'Space Grotesk', stack: "'FD Space Grotesk', system-ui, sans-serif" },
  fraunces: { name: 'Fraunces (serif)', stack: "'FD Fraunces', Georgia, 'Times New Roman', serif" },
  mono: { name: 'JetBrains Mono', stack: "'FD JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace" },
};

export const GRADIENTS: { id: string; name: string; a: string; b: string }[] = [
  { id: 'aurora', name: 'Aurora', a: '#7c5cff', b: '#19d3c5' },
  { id: 'sunset', name: 'Sunset', a: '#ff7a59', b: '#ffb93b' },
  { id: 'ocean', name: 'Ocean', a: '#2d6bff', b: '#27d6ff' },
  { id: 'forest', name: 'Forest', a: '#14b87a', b: '#c8e04a' },
  { id: 'royal', name: 'Royal', a: '#b14cff', b: '#ff5fa8' },
  { id: 'graphite', name: 'Graphite', a: '#8a97a8', b: '#e6ecf5' },
];

export interface Appearance {
  layout: LayoutId;
  /** hex colours; empty string = use the layout's own */
  accent: string;
  gradient: string;
  text: string;
  background: string;
  surface: string;
  panel: string;
  /** 0 to 100 */
  border: number;
  shadow: number;
  /** corner radius, px */
  radius: number;
  headingFont: FontId;
  bodyFont: FontId;
  /** text scale */
  scale: number;
  motion: 'auto' | 'reduce' | 'full';
}

export const DEFAULT_APPEARANCE: Appearance = {
  layout: 'glass', accent: '', gradient: 'aurora', text: '', background: '', surface: '', panel: '',
  border: 50, shadow: 50, radius: 16, headingFont: 'bricolage', bodyFont: 'inter', scale: 1, motion: 'auto',
};

const KEY = 'flashdrop.appearance.v1';
const HEX = /^#[0-9a-fA-F]{6}$/;
const isLayout = (x: unknown): x is LayoutId => LAYOUTS.some((l) => l.id === x);
const isFont = (x: unknown): x is FontId => typeof x === 'string' && x in FONTS;
const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
const hex = (v: unknown) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : '');

/** Validate anything (stored or imported) into a safe Appearance. Unknown keys are dropped. */
export function normalizeAppearance(o: unknown): Appearance {
  const x = (typeof o === 'object' && o !== null ? o : {}) as Record<string, unknown>;
  const d = DEFAULT_APPEARANCE;
  return {
    layout: isLayout(x.layout) ? x.layout : d.layout,
    accent: hex(x.accent), text: hex(x.text), background: hex(x.background), surface: hex(x.surface), panel: hex(x.panel),
    gradient: GRADIENTS.some((g) => g.id === x.gradient) ? (x.gradient as string) : d.gradient,
    border: clamp(x.border, 0, 100, d.border), shadow: clamp(x.shadow, 0, 100, d.shadow), radius: Math.round(clamp(x.radius, 4, 32, d.radius)),
    headingFont: isFont(x.headingFont) ? x.headingFont : d.headingFont, bodyFont: isFont(x.bodyFont) ? x.bodyFont : d.bodyFont,
    scale: clamp(x.scale, 0.85, 1.3, 1), motion: x.motion === 'reduce' || x.motion === 'full' ? x.motion : 'auto',
  };
}

export function loadAppearance(): Appearance {
  try {
    return normalizeAppearance(JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}
export function saveAppearance(a: Appearance) {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(a));
  } catch {
    /* storage unavailable */
  }
}

/** Shareable theme file. Contains only appearance choices. */
export function exportTheme(a: Appearance): string {
  return JSON.stringify({ flashdropTheme: 1, ...a }, null, 2);
}
export function importTheme(text: string): Appearance {
  if (text.length > 20_000) throw new Error('That file is too large to be a FlashDrop theme.');
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    throw new Error('That is not valid theme JSON.');
  }
  if (typeof o !== 'object' || o === null || (o as Record<string, unknown>).flashdropTheme !== 1) throw new Error('That file is not a FlashDrop theme.');
  return normalizeAppearance(o);
}

/* ---- colour maths (WCAG 2.x) ---- */
const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export function luminance(h: string): number {
  const n = parseInt(h.slice(1), 16);
  return 0.2126 * lin(((n >> 16) & 255) / 255) + 0.7152 * lin(((n >> 8) & 255) / 255) + 0.0722 * lin((n & 255) / 255);
}
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** Black or white text, whichever reads better on this colour. */
export const readableOn = (bg: string): string => (contrastRatio(bg, '#ffffff') >= contrastRatio(bg, '#0b1220') ? '#ffffff' : '#0b1220');

/** Apply to the document. Only touches the root element's attributes and custom properties. */
export function applyAppearance(a: Appearance, root: HTMLElement = document.documentElement) {
  root.dataset.layout = a.layout;
  root.dataset.motion = a.motion;
  const set = (k: string, v: string) => (v ? root.style.setProperty(k, v) : root.style.removeProperty(k));
  const g = GRADIENTS.find((x) => x.id === a.gradient) ?? GRADIENTS[0];
  set('--grad-a', g.a);
  set('--grad-b', g.b);
  set('--accent', a.accent);
  set('--accent-ink', a.accent ? readableOn(a.accent) : '');
  set('--ink', a.text);
  set('--bg', a.background);
  set('--surface', a.surface);
  set('--raised', a.panel);
  root.style.setProperty('--line-strength', String(a.border / 100));
  root.style.setProperty('--shadow-strength', String(a.shadow / 100));
  root.style.setProperty('--radius', `${a.radius}px`);
  root.style.setProperty('--scale', String(a.scale));
  root.style.setProperty('--font-heading', FONTS[a.headingFont].stack);
  root.style.setProperty('--font-body', FONTS[a.bodyFont].stack);
}

/** The live appearance. Layout switches only change attributes and CSS variables, so no page state is lost. */
export const current: { a: Appearance } = { a: loadAppearance() };
export function updateAppearance(patch: Partial<Appearance>) {
  current.a = normalizeAppearance({ ...current.a, ...patch });
  saveAppearance(current.a);
  applyAppearance(current.a);
}
