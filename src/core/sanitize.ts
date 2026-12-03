/** Filename and path safety for files received from an untrusted peer. */

/** Remove C0 control characters and DEL. */
export function stripControl(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c > 0x1f && c !== 0x7f) out += ch;
  }
  return out;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
export const MAX_NAME_LENGTH = 200;
export const MAX_PATH_DEPTH = 12;

/** Make a single path segment safe on Windows, macOS, Linux, Android and iOS. */
export function sanitizeSegment(raw: string): string {
  let s = String(raw)
    .normalize('NFC')
    // control characters, path separators and characters Windows forbids
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    // bidi override / zero-width characters used to disguise extensions
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .trim();
  // Windows silently strips trailing dots and spaces.
  s = s.replace(/[. ]+$/g, '');
  // Leading dots would create hidden files or "." / "..".
  s = s.replace(/^\.+/, '_');
  if (s === '') s = 'file';
  if (RESERVED.test(s)) s = '_' + s;
  if (s.length > MAX_NAME_LENGTH) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : '';
    s = s.slice(0, MAX_NAME_LENGTH - ext.length) + ext;
  }
  return s;
}

/** Sanitize a relative path ("photos/2024/a.jpg") into safe segments. Never absolute, never "..". */
export function sanitizePath(raw: string): string[] {
  const parts = String(raw)
    .split(/[\\/]+/)
    .filter((p) => p !== '' && p !== '.' && p !== '..')
    .slice(0, MAX_PATH_DEPTH)
    .map(sanitizeSegment);
  return parts.length ? parts : ['file'];
}

/** Return a name not present in `taken` by appending " (n)" before the extension. Case-insensitive. */
export function uniqueName(name: string, taken: Set<string>): string {
  const lower = (x: string) => x.toLowerCase();
  if (!taken.has(lower(name))) {
    taken.add(lower(name));
    return name;
  }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i < 100000; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!taken.has(lower(candidate))) {
      taken.add(lower(candidate));
      return candidate;
    }
  }
  throw new Error('Could not find a unique file name');
}

const DANGEROUS_EXT = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|js|jse|wsf|jar|apk|app|dmg|sh|lnk|hta|reg)$/i;
/** Informational only: the UI warns before saving executable-type files. FlashDrop never opens received files. */
export function isPotentiallyExecutable(name: string): boolean {
  return DANGEROUS_EXT.test(name);
}
