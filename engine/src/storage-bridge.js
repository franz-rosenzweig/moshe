// A folder the app's native shell looks after, reached over a message channel.
//
// The page cannot open a folder on the Mac or on Android itself; the shell
// can. So the shell answers a small set of requests — the storage calls in
// storage.js, plus "which folder is this" and two for switching — and this
// turns them back into a storage the engine can use. docs/BRIDGE.md is the
// protocol, for the shells' side; this is the page's.
//
// Two transports carry the same messages:
//   macOS    window.webkit.messageHandlers.mosheStorage.postMessage(msg)
//            → a Promise of the reply (WKScriptMessageHandlerWithReply)
//   Android  window.MosheStorage.request(id, json), a @JavascriptInterface,
//            answered later by window.__mosheStorageReply(id, json) — Android
//            has no promise across the bridge, so replies come back by id
// A shell that would rather hand over an object with the storage methods
// (a test, a future shell) sets window.mosheStorage and is used as it is.
import { StorageError, fetchBytes } from './storage.js';

export const PROTOCOL = 1;

export class BridgeStorage {
  /**
   * @param {(msg: {v: number, op: string, args: object}) => Promise<{ok?: any, error?: {code: string, message: string}}>} send
   * @param {string} [kind]
   */
  constructor(send, kind = 'device') {
    this._send = send;
    this.kind = kind;
  }

  async _call(op, args = {}) {
    let reply;
    try {
      reply = await this._send({ v: PROTOCOL, op, args });
    } catch (e) {
      // the transport itself failed: WebKit turns a native errorMessage into this
      throw new StorageError('EIO', `${op}: ${e && e.message ? e.message : e}`);
    }
    if (reply && typeof reply === 'object' && reply.error) {
      throw new StorageError(reply.error.code || 'EIO', `${op}: ${reply.error.message || reply.error.code}`);
    }
    return reply && typeof reply === 'object' ? reply.ok : undefined;
  }

  async list() {
    const r = (await this._call('list')) || {};
    // mtimes, if the shell gives them, let a rescan read only what changed
    return { files: [...(r.files || [])], dirs: [...(r.dirs || [])], ...(r.mtimes ? { mtimes: r.mtimes } : {}) };
  }

  async read(path) {
    const r = await this._call('read', { path });
    return r ? { text: r.text, mtime: r.mtime } : null;
  }

  async readMany(paths) {
    const r = await this._call('readMany', { paths });
    if (!Array.isArray(r) || r.length !== paths.length) throw new StorageError('EIO', 'readMany: the shell answered for the wrong files');
    return r.map((x) => (x ? { text: x.text, mtime: x.mtime } : null));
  }

  async write(path, text) {
    const r = await this._call('write', { path, text });
    return { mtime: r && r.mtime !== undefined ? r.mtime : Date.now() };
  }

  /** Bytes (an image), base64 — op `writeBytes` (docs/BRIDGE.md). */
  async writeRaw(path, blob) {
    const r = await this._call('writeBytes', { path, base64: toBase64(new Uint8Array(await blob.arrayBuffer())) });
    return { mtime: r && r.mtime !== undefined ? r.mtime : Date.now() };
  }

  /** Where the page loads a file of the library from: the shell serves them at /_library/ (docs/BRIDGE.md §1). */
  rawUrl(path) { return `/_library/${path.split('/').map(encodeURIComponent).join('/')}`; }

  /** A file as it is (a picture), from /_library/: null if it is not there. */
  readBytes(path, max = Infinity) { return fetchBytes(this.rawUrl(path), max); }

  async remove(path) { await this._call('remove', { path }); }
  async move(from, to) { await this._call('move', { from, to }); }
  /** A file copied as it is (a picture): its bytes read where the shell serves them and written back with writeBytes. */
  async copy(from, to) {
    const r = await fetch(this.rawUrl(from));
    if (!r.ok) throw new StorageError('ENOENT', `not there: ${from}`);
    await this.writeRaw(to, await r.blob());
  }
  async mkdir(path) { await this._call('mkdir', { path }); }
  async removeDir(path) { return (await this._call('removeDir', { path })) !== false; }

  /** { name, detail?, canPick, canUseServer, pollSeconds? }: what Settings shows. */
  async info() {
    try { return (await this._call('info')) || {}; } catch { return {}; }
  }

  /**
   * A fetch() the shell makes for the page (op `http`, docs/BRIDGE.md), for a
   * shell whose `info` says `http: true`. No CORS stands in a native request's
   * way, so the built-in sync reaches WebDAV servers that answer no page from
   * another site (Nextcloud, most others).
   *
   * A body that is bytes (a picture the sync sends) goes as `bodyBase64`, and
   * `init.binary` asks for the answer's body the same way, so a photo is never
   * read as text on the way. `init.timeout` (seconds) is the shell's, for a
   * photo on a slow line; the shell's own is 30.
   */
  httpFetch() {
    return async (url, init = {}) => {
      const args = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: null };
      const b = init.body;
      if (b instanceof Uint8Array || b instanceof ArrayBuffer || (typeof Blob === 'function' && b instanceof Blob)) {
        args.bodyBase64 = toBase64(b instanceof Uint8Array ? b : new Uint8Array(b instanceof ArrayBuffer ? b : await b.arrayBuffer()));
      } else if (b !== undefined && b !== null) args.body = String(b);
      if (init.binary) args.base64 = true;
      if (init.timeout) args.timeout = init.timeout;
      const r = await this._call('http', args);
      const status = Number(r && r.status) || 0;
      if (!status) throw new TypeError('the request failed');
      const noBody = [101, 204, 205, 304].includes(status);
      const body = noBody ? null : r && typeof r.bodyBase64 === 'string' ? fromBase64(r.bodyBase64) : String((r && r.body) ?? '');
      return new Response(body, { status, headers: (r && r.headers) || {} });
    };
  }

  /** Tell a shell whose `info` says `changes: true` that the vault changed
   *  (op `changed`), so its menu bar, badge, reminders and widgets can ask
   *  again. Nothing waits on it, and a failure is nobody's business. */
  changed(paths) {
    this._call('changed', { paths }).catch(() => {});
  }

  /** Ask the shell to offer a different folder. It reloads the page if one is chosen. */
  async pick() { return this._call('pick'); }

  /** Ask the shell to go back to the server. It reloads the page from there. */
  async useServer() { return this._call('useServer'); }
}

/** Bytes as base64, a chunk at a time (a photo is too many arguments for one fromCharCode). */
export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** base64 as bytes. */
export function fromBase64(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** macOS: a WKScriptMessageHandlerWithReply named mosheStorage. */
export function webkitTransport(handler) {
  return (msg) => handler.postMessage(msg);
}

/** Android: a @JavascriptInterface with request(int id, String json), which
 *  answers through window.__mosheStorageReply(id, json). */
export function androidTransport(iface, win = globalThis) {
  let next = 1;
  const waiting = new Map();
  const previous = win.__mosheStorageReply;
  win.__mosheStorageReply = (id, json) => {
    const w = waiting.get(id);
    if (!w) { if (previous) previous(id, json); return; }
    waiting.delete(id);
    try { w.resolve(typeof json === 'string' ? JSON.parse(json) : json); } catch (e) { w.reject(e); }
  };
  return (msg) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    try { iface.request(id, JSON.stringify(msg)); } catch (e) { waiting.delete(id); reject(e); }
  });
}

/** The storage this page's shell provides, or null in a browser. */
export function detectNativeStorage(win = globalThis) {
  if (!win) return null;
  const given = win.mosheStorage;
  if (given && typeof given.list === 'function' && typeof given.write === 'function') return given;
  const wk = win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.mosheStorage;
  if (wk && typeof wk.postMessage === 'function') return new BridgeStorage(webkitTransport(wk));
  const android = win.MosheStorage;
  if (android && typeof android.request === 'function') return new BridgeStorage(androidTransport(android, win));
  return null;
}
