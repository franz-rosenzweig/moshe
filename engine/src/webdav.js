// Built-in sync: this device's library kept in step with a folder on a
// WebDAV server — the Moshe server's own (/dav, server/src/dav.js), Nextcloud,
// Synology, any other. Dvarim's (engine/src/webdav.js there), with Moshe's
// merge: sheets as text, folders' settings key by key.
//
// A sync tool that only moves files cannot know what either side started
// from, so a file both changed is a conflict copy, merged later without a
// base. This sync knows: for every file it keeps the text both sides last
// agreed on, so a file changed on both is merged against exactly that
// (merge.js). And every write it makes on the server is conditional on the
// server's file being the one it merged with (If-Match), so nothing written
// there in the meantime is overwritten: that file waits for the next round.
//
//   changed here only          → sent
//   changed there only         → taken
//   changed on both            → merged against the last agreed text, then both
//   deleted on one side,
//     untouched on the other   → deleted on both
//     changed on the other     → kept, with the change
//
// A folder's .moshe.json and the library's library.json merge key by key,
// the newer value winning (merge.js, mergeSidecar), whatever the base.
//
// Pictures, and everything else in a _media folder (store.js, syncableMedia),
// go after the text, in the background, so a phone's photos never hold up a
// sheet. A picture is only ever sent or taken whole, as bytes, never merged:
//
//   added or replaced here only          → sent
//   added or replaced there only         → taken
//   deleted on one side,
//     untouched on the other             → deleted on both
//     replaced on the other              → kept, as replaced
//   replaced on both, differently        → the newer kept under its name, and
//                                          the older beside it, "name (older).jpg"
//
// What was last agreed lives in .moshe/webdav.json, on this device only, and
// for the pictures in .moshe/webdav-media.json: each one's SHA-1 and the
// server's etag, and its modification time here, so a picture that has not
// changed is not read again.
import { parseXml, findAll, find, findText } from './xml.js';
import { MAX_MEDIA, MEDIA, Store, TRASH, baseName, dirOf, joinPath, readText, syncable, syncableMedia } from './store.js';
import { sha1Bytes } from './sha1.js';

const DAV = 'DAV:';
export const SYNC_STATE = '.moshe/webdav.json';
export const MEDIA_STATE = '.moshe/webdav-media.json';
/** Seconds a picture's request may take: a 10 MB photo on a slow phone line. */
const MEDIA_TIMEOUT = 300;
const sameContent = (a, b) => a === b;
const mergeText = (base, ours, theirs, rel) => Store.mergeFor(rel, base, ours, theirs);
/** Folders a listing goes into: the library's own and their _media, and .moshe and its trash. */
const walkInto = (rel) => {
  if (rel === '.moshe' || rel === TRASH || rel.startsWith(TRASH + '/')) return true;
  const parts = rel.split('/'), name = parts[parts.length - 1];
  if (name.startsWith('.') || name === 'node_modules') return false;
  return !name.startsWith('_') || name === MEDIA || parts.slice(0, -1).includes(MEDIA);
};

const MEDIA_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  pdf: 'application/pdf', md: 'text/markdown',
};
const mediaType = (rel) => MEDIA_TYPES[rel.slice(rel.lastIndexOf('.') + 1).toLowerCase()] || 'application/octet-stream';

/** The SHA-1 an OC-Checksum header gives (Nextcloud's, and the Moshe server's), or null. */
function checksumOf(header) {
  const m = /(?:^|[\s,])SHA1:([0-9a-f]{40})\b/iu.exec(header || '');
  return m ? m[1].toLowerCase() : null;
}

export class SyncError extends Error {
  /** @param {number} status  the server's answer; 0 when there was none (`unreachable`) */
  constructor(message, status = 0, { unreachable = false } = {}) {
    super(message);
    this.status = status;
    this.unreachable = unreachable;
  }
}

/** UTF-8 text as base64, for Basic auth (btoa takes only Latin-1). */
function base64(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** A vault path as the last part of a URL: each segment escaped, the slashes kept. */
const encodePath = (rel) => rel.split('/').map(encodeURIComponent).join('/');

/**
 * @param {string} url   the folder on the server, e.g. https://cloud.example.com/remote.php/dav/files/me/Moshe/
 * @param {object} cred  { user, password } for Basic, or { token } for a Moshe server's device token
 */
export function davClient(url, cred = {}, fetchFn = globalThis.fetch.bind(globalThis), timeoutMs = 30000) {
  const root = new URL(url.endsWith('/') ? url : url + '/');
  const auth = cred.token ? `Bearer ${cred.token}`
    : cred.user || cred.password ? `Basic ${base64(`${cred.user || ''}:${cred.password || ''}`)}` : null;

  /** `binary`: the answer's body as bytes. `timeout`: seconds, for a picture (the shell's fetch is told too). */
  async function request(method, rel, { headers = {}, body, binary = false, timeout = 0 } = {}) {
    const target = new URL(encodePath(rel), root);
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeout ? timeout * 1000 : timeoutMs) : null;
    let res, text = '', bytes = null;
    try {
      try {
        res = await fetchFn(target.href, {
          method, body,
          headers: { ...(auth ? { Authorization: auth } : {}), ...headers },
          ...(ctl ? { signal: ctl.signal } : {}),
          credentials: 'omit',
          ...(binary ? { binary: true } : {}), ...(timeout ? { timeout } : {}),
        });
        if (method === 'HEAD') { /* no body */ } else if (binary && res.status === 200) bytes = new Uint8Array(await res.arrayBuffer());
        else text = await res.text();
      } catch (e) {
        throw new SyncError(`could not reach ${root.host}: ${e && e.message ? e.message : e}`, 0, { unreachable: true });
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) {
      throw new SyncError(res.status === 401 ? 'the server did not accept the name and password (or token)' : 'the server refused access to that folder', res.status);
    }
    return { status: res.status, etag: res.headers.get('etag'), text, bytes, headers: res.headers };
  }

  /** Every file below the folder: { texts: path -> etag, media: path -> {etag, length, modified} }
   *  (store.js: syncable, syncableMedia). A collection at a time (Depth: 1),
   *  which every server allows; Nextcloud refuses Depth: infinity. */
  async function list() {
    const files = new Map(), media = new Map();
    const body = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';
    const queue = [''];
    const seen = new Set();
    while (queue.length) {
      const dir = queue.shift();
      if (seen.has(dir)) continue;
      seen.add(dir);
      const r = await request('PROPFIND', dir, { headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body });
      if (r.status === 404 && dir === '') throw new SyncError(`there is no folder at ${root.href}`, 404);
      if (r.status !== 207) throw new SyncError(`listing ${dir || 'the folder'} failed (HTTP ${r.status})`, r.status);
      let doc;
      try { doc = parseXml(r.text); } catch (e) { throw new SyncError(`the server's listing was not readable XML: ${e.message}`); }
      for (const resp of findAll(doc, DAV, 'response')) {
        let path;
        try { path = decodeURIComponent(new URL(findText(resp, DAV, 'href'), root).pathname); } catch { continue; }
        const base = decodeURIComponent(root.pathname);
        if (!path.startsWith(base)) continue;
        const rel = path.slice(base.length).replace(/\/+$/u, '');
        if (rel === dir) continue;                       // the collection itself
        let isDir = false, etag = null, length = null, modified = null;
        for (const ps of findAll(resp, DAV, 'propstat')) {
          if (!/\s2\d\d\s/u.test(` ${findText(ps, DAV, 'status')} `)) continue;
          const prop = find(ps, DAV, 'prop');
          const rt = find(prop, DAV, 'resourcetype');
          if (rt && find(rt, DAV, 'collection')) isDir = true;
          const e = findText(prop, DAV, 'getetag', null);
          if (e) etag = e.trim();
          const n = Number(findText(prop, DAV, 'getcontentlength', '').trim() || NaN);
          if (Number.isFinite(n)) length = n;
          const t = Date.parse(findText(prop, DAV, 'getlastmodified', '').trim());
          if (Number.isFinite(t)) modified = t;
        }
        if (isDir) {
          if (walkInto(rel)) queue.push(rel);
        } else if (syncable(rel)) files.set(rel, etag);
        else if (syncableMedia(rel)) media.set(rel, { etag, length, modified });
      }
    }
    return { texts: files, media };
  }

  async function get(rel) {
    const r = await request('GET', rel);
    if (r.status === 404) return null;
    if (r.status !== 200) throw new SyncError(`fetching ${rel} failed (HTTP ${r.status})`, r.status);
    return { text: readText({ text: r.text }).text, etag: r.etag };
  }

  /** A picture as it is: { bytes, etag, sha1 }, or null if it is not there. */
  async function getBytes(rel) {
    const r = await request('GET', rel, { binary: true, timeout: MEDIA_TIMEOUT });
    if (r.status === 404) return null;
    if (r.status !== 200) throw new SyncError(`fetching ${rel} failed (HTTP ${r.status})`, r.status);
    const sha1 = sha1Bytes(r.bytes);
    const said = checksumOf(r.headers.get('oc-checksum'));
    if (said && said !== sha1) throw new SyncError(`${rel} came damaged; it is fetched again next time`);
    return { bytes: r.bytes, etag: r.etag, sha1 };
  }

  /** Write, only if the server's file is still `etag` (null: only if it has none).
   *  → the new etag (null if the server did not say), or false if it had changed. */
  async function put(rel, text, etag) {
    return send(rel, { 'Content-Type': rel.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8' }, text, etag);
  }

  /** A picture's bytes, the same way; the server checks them against their SHA-1 (OC-Checksum). */
  async function putBytes(rel, bytes, etag, sha1) {
    return send(rel, { 'Content-Type': mediaType(rel), 'OC-Checksum': `SHA1:${sha1}` }, bytes, etag, MEDIA_TIMEOUT);
  }

  async function send(rel, headers, body, etag, timeout = 0) {
    headers = { ...headers, ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }) };
    let r = await request('PUT', rel, { headers, body, timeout });
    if (r.status === 409 && rel.includes('/')) {             // its folder is not there yet
      const parts = rel.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i++) {
        const m = await request('MKCOL', parts.slice(0, i).join('/') + '/');
        if (![201, 405].includes(m.status)) throw new SyncError(`making the folder ${parts.slice(0, i).join('/')} failed (HTTP ${m.status})`, m.status);
      }
      r = await request('PUT', rel, { headers, body, timeout });
    }
    if (r.status === 412) return false;
    if (r.status < 200 || r.status >= 300) throw new SyncError(`sending ${rel} failed (HTTP ${r.status})`, r.status);
    return r.etag || null;
  }

  /** Delete, only if the server's file is still `etag`. → false if it had changed. */
  async function remove(rel, etag) {
    const r = await request('DELETE', rel, { headers: etag ? { 'If-Match': etag } : {} });
    if (r.status === 412) return false;
    if (r.status === 404 || (r.status >= 200 && r.status < 300)) return true;
    throw new SyncError(`deleting ${rel} failed (HTTP ${r.status})`, r.status);
  }

  return { root: root.href, list, get, put, remove, getBytes, putBytes };
}

/**
 * Keeps a store's vault in step with a WebDAV folder.
 * @param {import('./store.js').Store} store
 * @param {object} opts
 * @param {string} opts.url
 * @param {string} [opts.user]
 * @param {string} [opts.password]
 * @param {string} [opts.token]
 * @param {typeof fetch} [opts.fetch]  a shell's own, which no CORS stands in the way of
 */
export class WebDavSync {
  constructor(store, opts) {
    this.store = store;
    this.url = opts.url;
    this.client = davClient(opts.url, opts, opts.fetch || globalThis.fetch.bind(globalThis), opts.timeoutMs);
    this.running = null;
    this.picturing = null;       // the pictures' pass, while one runs
    this.lastPictures = null;
    this._again = false;
    this.stopped = false;
  }

  async _loadState(file = SYNC_STATE) {
    const r = await this.store.storage.read(file);
    try {
      const v = r ? JSON.parse(r.text) : null;
      if (v && v.url === this.client.root && v.files && typeof v.files === 'object') return v;
    } catch { /* unreadable: start again, which loses nothing (below) */ }
    return { url: this.client.root, files: {} };
  }

  async _saveState(state, file = SYNC_STATE) {
    const sorted = Object.fromEntries(Object.entries(state.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    await this.store.storage.write(file, JSON.stringify({ url: state.url, at: state.at, files: sorted }));
  }

  /** One round, or the one already running: the text, and then the pictures
   *  in the background. What it resolves to says what the text did, and
   *  `pictures`, a promise, what the pictures did. */
  sync() {
    if (!this.running) this.running = this._round().finally(() => { this.running = null; });
    return this.running;
  }

  /** Resolves when the pictures have caught up with the last round, to what they did. */
  pictures() {
    return this.picturing || Promise.resolve(this.lastPictures);
  }

  /** No more pictures after the one on its way (Stop Syncing). */
  stop() { this.stopped = true; }

  async _round() {
    const store = this.store, dav = this.client;
    const out = { sent: [], taken: [], merged: [], deleted: [], waiting: [], at: store.now() };
    await store.scanChanges();                            // what Obsidian or another app changed here
    const local = await store.syncTexts();
    const listed = await dav.list();
    const remote = listed.texts;
    const state = await this._loadState();
    const agreed = state.files;
    const now = (rel) => (store._disk.has(rel) ? store._disk.get(rel).text : undefined);

    const paths = [...new Set([...local.keys(), ...remote.keys(), ...Object.keys(agreed)])]
      .filter((p) => syncable(p)).sort();
    for (const rel of paths) {
      const L = local.get(rel), R = remote.get(rel), S = agreed[rel];
      const here = S ? L !== S.base : L !== undefined;
      const there = S ? R !== S.etag : R !== undefined;
      if (!here && !there) continue;
      // Whatever is decided below was decided on L. If the page changed the
      // file while the server was being asked, it waits for the next round.
      const unchanged = () => now(rel) === L;

      if (here && !there) {
        if (L === undefined) {
          if (R === undefined || await dav.remove(rel, R)) { delete agreed[rel]; out.deleted.push(rel); } else out.waiting.push(rel);
        } else {
          const etag = await dav.put(rel, L, R ?? null);
          if (etag === false) out.waiting.push(rel);
          else { agreed[rel] = { etag, base: L }; out.sent.push(rel); }
        }
        continue;
      }
      if (!here && there) {
        if (R === undefined) {
          if (!unchanged()) { out.waiting.push(rel); continue; }
          if (L !== undefined) store.receive(rel, null);
          delete agreed[rel];
          out.deleted.push(rel);
        } else {
          const got = await dav.get(rel);
          if (!got || !unchanged()) { out.waiting.push(rel); continue; }
          store.receive(rel, got.text);
          agreed[rel] = { etag: got.etag || R, base: got.text };
          out.taken.push(rel);
        }
        continue;
      }
      // changed on both sides
      if (L === undefined && R === undefined) { delete agreed[rel]; continue; }
      if (R === undefined) {                                     // deleted there, changed here: kept
        const etag = await dav.put(rel, L, null);
        if (etag === false) out.waiting.push(rel);
        else { agreed[rel] = { etag, base: L }; out.sent.push(rel); }
        continue;
      }
      const got = await dav.get(rel);
      if (!got || !unchanged()) { out.waiting.push(rel); continue; }
      if (L === undefined) {                                     // deleted here, changed there: kept
        store.receive(rel, got.text);
        agreed[rel] = { etag: got.etag || R, base: got.text };
        out.taken.push(rel);
        continue;
      }
      const merged = mergeText(S ? S.base : '', L, got.text, rel).text;
      if (merged === got.text || sameContent(merged, got.text, rel)) {
        store.receive(rel, got.text);
        agreed[rel] = { etag: got.etag || R, base: got.text };
        out.taken.push(rel);
        continue;
      }
      store.receive(rel, merged);
      await store.flush();
      const mine = now(rel);                                     // as the store keeps it
      const etag = await dav.put(rel, mine, got.etag || R);
      if (etag === false) { out.waiting.push(rel); continue; }   // changed there again: merged next round, from the same base
      agreed[rel] = { etag, base: mine };
      out.merged.push(rel);
    }

    await store.flush();
    state.at = out.at;
    await this._saveState(state);
    out.pictures = this._pictures(listed.media);
    return out;
  }

  // ------------------------------------------------------------------ pictures
  /** The pictures' pass, after a round's text; one at a time, and once more
   *  if a round ended while one ran. Never rejects: an error is its report's. */
  _pictures(remote) {
    if (this.picturing) { this._again = true; return this.picturing; }
    const run = async () => {
      let report = await this._picturePass(remote);
      while (this._again && !this.stopped) {
        this._again = false;
        const next = await this._picturePass(null);
        for (const k of Object.keys(next)) report[k] = Array.isArray(next[k]) ? [...(report[k] || []), ...next[k]] : next[k];
        if (!next.error) delete report.error;
      }
      this.lastPictures = report;
      return report;
    };
    this.picturing = run().finally(() => { this.picturing = null; });
    return this.picturing;
  }

  async _picturePass(remote) {
    const store = this.store, storage = store.storage;
    const out = { sent: [], taken: [], deleted: [], kept: [], waiting: [], at: store.now() };
    // IndexedDB keeps no pictures: nothing to carry
    if (typeof storage.readBytes !== 'function' || typeof storage.writeRaw !== 'function') return out;
    try {
      await store.flush();
      if (!remote) remote = (await this.client.list()).media;
      const listing = await storage.list();
      const state = await this._loadState(MEDIA_STATE);
      const here = new Set(listing.files.filter(syncableMedia));
      const queue = [...new Set([...here, ...remote.keys(), ...Object.keys(state.files)])].filter(syncableMedia).sort();
      const ctx = { remote, here, mtimes: listing.mtimes || null, agreed: state.files, out, queue, fresh: new Map() };
      let dirty = false;
      for (let i = 0; i < queue.length && !this.stopped; i++) {
        try {
          if (await this._picture(queue[i], ctx)) dirty = true;
        } catch (e) {
          if (e && (e.unreachable || e.status === 401 || e.status === 403)) throw e;
          if (!(e && e.code === 'EFBIG')) out.waiting.push(queue[i]);   // too large to carry (a video): left where it is
        }
        ctx.fresh.delete(queue[i]);
        if (dirty && i % 8 === 7) { await this._saveState(state, MEDIA_STATE); dirty = false; }   // a pass cut short keeps what it did
      }
      state.at = out.at;
      await this._saveState(state, MEDIA_STATE);
    } catch (e) {
      out.error = e && e.message ? e.message : String(e);
    }
    return out;
  }

  /** One picture's turn (the table at the top). → true if what was agreed changed. */
  async _picture(rel, ctx) {
    const store = this.store, dav = this.client;
    const { agreed, remote, out } = ctx;
    const S = agreed[rel], R = remote.get(rel);
    if (R && R.length > MAX_MEDIA) return false;             // too large to carry: left where it is
    let L = null;                                            // {sha1, mtime, bytes?}: read only if it may have changed
    if (ctx.here.has(rel)) {
      const mtime = ctx.mtimes ? ctx.mtimes[rel] : undefined;
      if (S && mtime !== undefined && S.mtime === mtime) L = { sha1: S.sha1, mtime };
      else {
        const bytes = ctx.fresh.get(rel) || await store.storage.readBytes(rel, MAX_MEDIA);
        if (bytes) L = { sha1: sha1Bytes(bytes), mtime, bytes };
      }
    }
    const here = S ? !L || L.sha1 !== S.sha1 : !!L;
    const there = S ? !R || R.etag !== S.etag : !!R;
    const agree = (etag, sha1, mtime) => { agreed[rel] = { etag, sha1, ...(mtime !== undefined ? { mtime } : {}) }; return true; };
    const wait = () => { out.waiting.push(rel); return false; };

    if (!here && !there) {
      if (L && S && L.mtime !== undefined && S.mtime !== L.mtime) return agree(S.etag, S.sha1, L.mtime);   // touched, not changed
      return false;
    }
    const send = async () => {
      const etag = await dav.putBytes(rel, L.bytes, R ? R.etag : null, L.sha1);
      if (etag === false) return wait();                    // changed there meanwhile: next round
      out.sent.push(rel);
      return agree(etag, L.sha1, L.mtime);
    };
    const take = async () => {
      const got = await dav.getBytes(rel);
      if (!got) return wait();
      if (L && got.sha1 === L.sha1) return agree(got.etag || R.etag, L.sha1, L.mtime);   // the same picture on both
      if (!(await this._stillHere(rel, L))) return wait();  // changed here while it came: next round
      const w = await store.receiveFile(rel, got.bytes);
      out.taken.push(rel);
      return agree(got.etag || R.etag, got.sha1, w.mtime);
    };

    if (here && !there) {
      if (L) return send();
      if (!R) { delete agreed[rel]; return true; }
      if (!(await dav.remove(rel, R.etag))) return wait();
      delete agreed[rel];
      out.deleted.push(rel);
      return true;
    }
    if (!here && there) {
      if (R) return take();
      if (L) {
        if (!(await this._stillHere(rel, L))) return wait();
        await store.receiveFile(rel, null);
        out.deleted.push(rel);
      }
      delete agreed[rel];
      return true;
    }
    // changed on both sides
    if (!L && !R) { delete agreed[rel]; return true; }
    if (!R) return send();                                   // deleted there, replaced here: kept
    if (!L) return take();                                   // deleted here, replaced there: kept
    if (R.etag === `"${L.sha1}"`) return agree(R.etag, L.sha1, L.mtime);   // the same (a Moshe server's etag is the SHA-1)
    const got = await dav.getBytes(rel);
    if (!got) return send();                                 // deleted there meanwhile
    if (got.sha1 === L.sha1) return agree(got.etag || R.etag, L.sha1, L.mtime);
    // Two different pictures under one name: the newer keeps it, and the
    // older is kept beside it, here at once and there when its turn comes.
    const keep = this._keepName(rel, ctx);
    const hereAt = L.mtime ?? store.now(), thereAt = R.modified ?? 0;
    const older = thereAt > hereAt ? L.bytes : got.bytes;
    if (!(await this._stillHere(rel, L)) || !(await this._stillHere(keep, null))) return wait();
    await store.receiveFile(keep, older);
    ctx.here.add(keep);
    ctx.fresh.set(keep, older);
    ctx.queue.push(keep);
    out.kept.push(keep);
    if (thereAt > hereAt) {
      const w = await store.receiveFile(rel, got.bytes);
      out.taken.push(rel);
      return agree(got.etag || R.etag, got.sha1, w.mtime);
    }
    const etag = await dav.putBytes(rel, L.bytes, got.etag || R.etag, L.sha1);
    if (etag === false) return wait();
    out.sent.push(rel);
    return agree(etag, L.sha1, L.mtime);
  }

  /** Is the file here still what was decided on (L, or nothing)? Asked just
   *  before it is replaced or deleted, once this store's own changes are in. */
  async _stillHere(rel, L) {
    await this.store.flush();
    let bytes;
    try { bytes = await this.store.storage.readBytes(rel, MAX_MEDIA); } catch { return false; }
    if (!L) return bytes === null && !this.store.tree.files.has(rel);
    return !!bytes && sha1Bytes(bytes) === L.sha1;
  }

  /** "name (older).jpg" beside `rel`, taken neither here nor there. */
  _keepName(rel, ctx) {
    const dir = dirOf(rel), name = baseName(rel);
    const m = /(\.excalidraw\.md|\.[^.]*)$/u.exec(name);
    const ext = m && m.index > 0 ? m[1] : '', stem = name.slice(0, name.length - ext.length);
    const kids = this.store._kidsLower(dir);
    const there = new Set([...ctx.remote.keys(), ...ctx.here].map((p) => p.toLowerCase()));
    for (let n = 1; ; n++) {
      const p = joinPath(dir, `${stem} (older${n > 1 ? ` ${n}` : ''})${ext}`);
      if (!kids.has(baseName(p).toLowerCase()) && !there.has(p.toLowerCase())) return p;
    }
  }
}
