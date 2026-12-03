import { describe, expect, it } from 'vitest';
import { isPotentiallyExecutable, sanitizePath, sanitizeSegment, uniqueName } from '../../src/core/sanitize';

describe('sanitizeSegment', () => {
  it('keeps ordinary names', () => expect(sanitizeSegment('holiday photo.jpg')).toBe('holiday photo.jpg'));
  it('removes path separators and Windows-forbidden characters', () => {
    expect(sanitizeSegment('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
  });
  it('neutralises dot names and hidden-file prefixes', () => {
    expect(sanitizeSegment('..')).toBe('file');
    expect(sanitizeSegment('.')).toBe('file');
    expect(sanitizeSegment('.bashrc')).toBe('_bashrc');
  });
  it('strips trailing dots and spaces (Windows)', () => expect(sanitizeSegment('report.txt. . ')).toBe('report.txt'));
  it('prefixes Windows reserved device names', () => {
    expect(sanitizeSegment('CON')).toBe('_CON');
    expect(sanitizeSegment('nul.txt')).toBe('_nul.txt');
    expect(sanitizeSegment('com1')).toBe('_com1');
  });
  it('removes control and bidi-override characters used to fake extensions', () => {
    expect(sanitizeSegment('invoice\u202Egpj.exe')).toBe('invoicegpj.exe');
    expect(sanitizeSegment('a\u0000b\u001fc')).toBe('a_b_c');
  });
  it('caps length but keeps the extension', () => {
    const s = sanitizeSegment('x'.repeat(500) + '.pdf');
    expect(s.length).toBeLessThanOrEqual(200);
    expect(s.endsWith('.pdf')).toBe(true);
  });
  it('never returns an empty name', () => expect(sanitizeSegment('   ')).toBe('file'));
});

describe('sanitizePath', () => {
  it('drops traversal and absolute components', () => {
    expect(sanitizePath('../../etc/passwd')).toEqual(['etc', 'passwd']);
    expect(sanitizePath('/abs/olute/x.txt')).toEqual(['abs', 'olute', 'x.txt']);
    expect(sanitizePath('C:\\Windows\\system32\\x.dll')).toEqual(['C_', 'Windows', 'system32', 'x.dll']);
  });
  it('limits depth', () => expect(sanitizePath(Array(40).fill('d').join('/')).length).toBe(12));
  it('falls back for empty input', () => expect(sanitizePath('//..//')).toEqual(['file']));
});

describe('uniqueName', () => {
  it('numbers duplicates case-insensitively', () => {
    const t = new Set<string>();
    expect(uniqueName('a.txt', t)).toBe('a.txt');
    expect(uniqueName('A.TXT', t)).toBe('A (1).TXT');
    expect(uniqueName('a.txt', t)).toBe('a (2).txt');
  });
});

describe('isPotentiallyExecutable', () => {
  it('flags executables only', () => {
    expect(isPotentiallyExecutable('setup.EXE')).toBe(true);
    expect(isPotentiallyExecutable('photo.jpg')).toBe(false);
  });
});
