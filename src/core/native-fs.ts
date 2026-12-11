/**
 * Native file saving for the app shells (Tauri desktop, Android). Browsers have the File System Access API
 * (`showSaveFilePicker`, `showDirectoryPicker`); WebViews usually do not, or do not behave well. The receiving code in
 * sink.ts already streams through that API, so a shell provides the same two functions, backed by the operating
 * system's own save and folder dialogs. Nothing else in the transfer code changes.
 *
 * Safety model: the page never sees a real path. The shell returns small integer handles for what the USER picked in a
 * native dialog; every later call names a handle plus a relative path the shell re-validates and never lets escape that
 * folder. Existing files are never overwritten inside a chosen folder.
 */
export interface NativeFsBackend {
  /** Native "save as" dialog. null when the user cancels. */
  pickSave(suggestedName: string): Promise<{ handle: number; name: string } | null>;
  /** Native folder dialog. null when the user cancels. */
  pickFolder(): Promise<{ handle: number; name: string } | null>;
  exists(folder: number, dirs: string[], name: string): Promise<boolean>;
  /** Opens a writer. For a save-dialog handle `dirs` is empty and `name` ignored. Fails if the target already exists in a folder. */
  open(handle: number, dirs: string[], name: string): Promise<number>;
  write(writer: number, chunk: Uint8Array): Promise<void>;
  /** Finishes the file and returns its final name. */
  close(writer: number): Promise<string>;
  /** Deletes the partial file. */
  abort(writer: number): Promise<void>;
}

/** Largest piece sent to the shell in one call. Bigger writes are split, so a 256 KiB chunk or a 1 GiB write never builds a huge message. */
export const NATIVE_WRITE_MAX = 1024 * 1024;

interface Writable { write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }
interface FileHandleLike { name: string; createWritable(): Promise<Writable> }
interface DirHandleLike {
  name: string;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FileHandleLike>;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandleLike>;
}

const domError = (name: string, msg: string) => Object.assign(new Error(msg), { name });

function writable(b: NativeFsBackend, handle: number, dirs: string[], name: string): FileHandleLike['createWritable'] {
  return async () => {
    const id = await b.open(handle, dirs, name);
    let done = false;
    return {
      async write(data: Uint8Array) {
        if (done) throw new Error('The file is already closed.');
        for (let o = 0; o < data.length; o += NATIVE_WRITE_MAX) await b.write(id, data.subarray(o, Math.min(o + NATIVE_WRITE_MAX, data.length)));
      },
      async close() {
        if (done) return;
        done = true;
        await b.close(id);
      },
      async abort() {
        if (done) return;
        done = true;
        await b.abort(id);
      },
    };
  };
}

function dirHandle(b: NativeFsBackend, handle: number, dirs: string[], name: string): DirHandleLike {
  return {
    name,
    async getFileHandle(fileName, o) {
      if (!o?.create) {
        if (!(await b.exists(handle, dirs, fileName))) throw domError('NotFoundError', 'No such file.');
        return { name: fileName, createWritable: writable(b, handle, dirs, fileName) };
      }
      return { name: fileName, createWritable: writable(b, handle, dirs, fileName) };
    },
    async getDirectoryHandle(child) {
      return dirHandle(b, handle, [...dirs, child], child); // the shell creates folders when the first file is opened
    },
  };
}

export function createNativePickers(b: NativeFsBackend) {
  return {
    async showSaveFilePicker(o?: { suggestedName?: string }): Promise<FileHandleLike> {
      const r = await b.pickSave(o?.suggestedName ?? 'FlashDrop-file');
      if (!r) throw domError('AbortError', 'The user cancelled.');
      return { name: r.name, createWritable: writable(b, r.handle, [], r.name) };
    },
    async showDirectoryPicker(): Promise<DirHandleLike> {
      const r = await b.pickFolder();
      if (!r) throw domError('AbortError', 'The user cancelled.');
      return dirHandle(b, r.handle, [], r.name);
    },
  };
}

/* ------------------------------------------------------------------ backends */

type TauriInvoke = (cmd: string, args?: unknown, opts?: { headers?: Record<string, string> }) => Promise<unknown>;

export function tauriBackend(invoke: TauriInvoke): NativeFsBackend {
  return {
    pickSave: async (suggestedName) => (await invoke('fs_pick_save', { suggestedName })) as { handle: number; name: string } | null,
    pickFolder: async () => (await invoke('fs_pick_folder')) as { handle: number; name: string } | null,
    exists: async (folder, dirs, name) => (await invoke('fs_exists', { folder, dirs, name })) as boolean,
    open: async (handle, dirs, name) => (await invoke('fs_open', { handle, dirs, name })) as number,
    // raw bytes in the request body, the writer id in a header: no base64, no JSON array of numbers
    write: async (writer, chunk) => void (await invoke('fs_write', chunk, { headers: { 'x-writer': String(writer) } })),
    close: async (writer) => (await invoke('fs_close', { writer })) as string,
    abort: async (writer) => void (await invoke('fs_abort', { writer })),
  };
}

/** What the Android shell exposes as `window.FlashDropNative` (see MainActivity.kt). Methods are synchronous; picking is asynchronous through a callback. */
export interface AndroidFsBridge {
  fsPick(kind: string, suggestedName: string): number;
  fsExists(folder: number, dirsJson: string, name: string): boolean;
  fsOpen(handle: number, dirsJson: string, name: string): number;
  fsWrite(writer: number, base64: string): boolean;
  fsClose(writer: number): string;
  fsAbort(writer: number): void;
}
type Resolver = (handle: number, name: string) => void;

function toBase64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export function androidBackend(bridge: AndroidFsBridge, g: { __fdFsResolve?: Resolver | ((id: number, handle: number, name: string) => void) } = globalThis as never): NativeFsBackend {
  const waiting = new Map<number, (r: { handle: number; name: string } | null) => void>();
  (g as { __fdFsResolve?: unknown }).__fdFsResolve = (id: number, handle: number, name: string) => {
    const w = waiting.get(id);
    waiting.delete(id);
    w?.(handle >= 0 ? { handle, name } : null);
  };
  const pick = (kind: string, suggested: string) =>
    new Promise<{ handle: number; name: string } | null>((res) => {
      const id = bridge.fsPick(kind, suggested);
      if (id < 0) return res(null);
      waiting.set(id, res);
    });
  return {
    pickSave: (n) => pick('save', n),
    pickFolder: () => pick('folder', ''),
    exists: async (f, d, n) => bridge.fsExists(f, JSON.stringify(d), n),
    open: async (h, d, n) => {
      const id = bridge.fsOpen(h, JSON.stringify(d), n);
      if (id < 0) throw new Error('Could not create the file (it may already exist, or the folder is no longer writable).');
      return id;
    },
    write: async (w, c) => {
      if (!bridge.fsWrite(w, toBase64(c))) throw new Error('Writing to storage failed (disk full or access revoked).');
    },
    close: async (w) => bridge.fsClose(w),
    abort: async (w) => bridge.fsAbort(w),
  };
}

/** iOS: WKWebView message handler that replies with a Promise (`WKScriptMessageHandlerWithReply`). Same shape as the other backends. */
export type IosPost = (message: Record<string, unknown>) => Promise<unknown>;

export function iosBackend(post: IosPost): NativeFsBackend {
  return {
    pickSave: async (suggestedName) => (await post({ op: 'pickSave', suggestedName })) as { handle: number; name: string } | null,
    pickFolder: async () => (await post({ op: 'pickFolder' })) as { handle: number; name: string } | null,
    exists: async (folder, dirs, name) => (await post({ op: 'exists', folder, dirs, name })) as boolean,
    open: async (handle, dirs, name) => {
      const id = (await post({ op: 'open', handle, dirs, name })) as number;
      if (typeof id !== 'number' || id < 0) throw new Error('Could not create the file.');
      return id;
    },
    write: async (writer, chunk) => {
      if ((await post({ op: 'write', writer, data: toBase64(chunk) })) !== true) throw new Error('Writing to storage failed.');
    },
    close: async (writer) => (await post({ op: 'close', writer })) as string,
    abort: async (writer) => void (await post({ op: 'abort', writer })),
  };
}

/**
 * Called once at startup. Inside a Tauri or Android shell this replaces the browser's picker functions with native ones.
 * In a normal browser it does nothing. Returns which shell was found.
 */
export function installNativePickers(g: Record<string, unknown> = globalThis as never): 'tauri' | 'android' | 'ios' | null {
  const tauri = (g.__TAURI__ as { core?: { invoke?: TauriInvoke } } | undefined)?.core?.invoke;
  const android = g.FlashDropNative as Partial<AndroidFsBridge> | undefined;
  let backend: NativeFsBackend | null = null;
  const ios = (g.webkit as { messageHandlers?: { flashdropFs?: { postMessage?: IosPost } } } | undefined)?.messageHandlers?.flashdropFs;
  let kind: 'tauri' | 'android' | 'ios' | null = null;
  if (typeof tauri === 'function') { backend = tauriBackend(tauri); kind = 'tauri'; }
  else if (android && typeof android.fsPick === 'function') { backend = androidBackend(android as AndroidFsBridge, g as never); kind = 'android'; }
  else if (ios && typeof ios.postMessage === 'function') { backend = iosBackend((m) => ios.postMessage!(m)); kind = 'ios'; }
  if (!backend) return null;
  const p = createNativePickers(backend);
  g.showSaveFilePicker = p.showSaveFilePicker;
  g.showDirectoryPicker = p.showDirectoryPicker;
  return kind;
}
