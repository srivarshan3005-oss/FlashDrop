import { describe, expect, it } from 'vitest';
import { contrastRatio, DEFAULT_APPEARANCE, exportTheme, FONTS, GRADIENTS, importTheme, LAYOUTS, normalizeAppearance, readableOn } from '../../src/ui/appearance';

describe('appearance', () => {
  it('offers the six layouts and several free fonts and gradients', () => {
    expect(LAYOUTS.map((l) => l.id)).toEqual(['glass', 'minimal', 'aurora', 'crystal', 'workspace', 'tech']);
    expect(Object.keys(FONTS).length).toBeGreaterThanOrEqual(6);
    expect(GRADIENTS.length).toBeGreaterThanOrEqual(6);
  });
  it('normalises hostile or broken input to safe values', () => {
    const a = normalizeAppearance({ layout: 'x', accent: 'red; background:url(//evil)', text: '#ABCDEF', radius: 999, scale: -2, headingFont: '<script>', motion: 'zzz', border: NaN });
    expect(a.layout).toBe('glass');
    expect(a.accent).toBe('');
    expect(a.text).toBe('#abcdef');
    expect(a.radius).toBe(32);
    expect(a.scale).toBe(0.85);
    expect(a.headingFont).toBe('bricolage');
    expect(a.motion).toBe('auto');
    expect(a.border).toBe(50);
    expect(normalizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
  });
  it('round-trips a theme file and rejects other JSON', () => {
    const a = { ...DEFAULT_APPEARANCE, layout: 'tech' as const, accent: '#12ab34', radius: 8 };
    expect(importTheme(exportTheme(a))).toEqual(a);
    expect(() => importTheme('{"layout":"tech"}')).toThrow(/not a FlashDrop theme/);
    expect(() => importTheme('nope')).toThrow(/valid theme JSON/);
    expect(() => importTheme('x'.repeat(30_000))).toThrow(/too large/);
  });
  it('computes WCAG contrast and picks readable text', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
    expect(readableOn('#ffffff')).toBe('#0b1220');
    expect(readableOn('#101820')).toBe('#ffffff');
    expect(contrastRatio(readableOn('#2d4bff'), '#2d4bff')).toBeGreaterThan(4.5);
  });
});
