// The library over WebDAV, for the built-in sync (engine/src/webdav.js): a
// device that keeps its own copy of the library (the Android app, say, with
// no Syncthing) keeps it in step with this one. Class 1 WebDAV, as much as a
// sync needs: OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL.
//
// A write is taken only if the device made it from the version here now
// (If-Match on the file's hash); the device merged with that version first,
// so what it sends is taken as it is. Only what a sync carries is offered
// (engine/src/store.js): the sheets, the folders' settings, the library's,
// the trash (syncable), and the pictures in the _media folders, as bytes
// (syncableMedia). Never anything else in the folder.
//
// A picture's etag is its SHA-1, as a sheet's is its text's, worked out once
// and kept while the file's size and time stay the same. A picture sent here
// is taken only if its bytes are the ones the device hashed (OC-Checksum).
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { extname, join } from 'node:path';
import { sha1 } from '../../engine/src/sha1.js';
import { MAX_MEDIA, TRASH, isGroupDir, syncable, syncableMedia } from '../../engine/src/store.js';
import { NodeStorage } from '../../engine/src/storage-node.js';
import { Files, MEDIA_TYPES } from './files.js';

export const DAV_PREFIX = '/dav/';
const MAX_FILE = 8 * 1024 * 1024;

const etagOf = (text) => `"${sha1(text)}"`;
const esc = (s) => s.replace(/[&<>"]/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hrefOf = (rel, dir) => DAV_PREFIX + rel.split('/').filter(Boolean).map(encodeURIComponent).join('/') + (dir && rel ? '/' : '');
const typeOf = (p) => (p.endsWith('.json') ? 'application/json' : 'text/markdown');
const mediaType = (p) => MEDIA_TYPES[extname(p).toLowerCase()] || (p.endsWith('.md') ? 'text/markdown' : 'application/octet-stream');

function listed(header, etag) {
  return String(header).split(',').map((s) => s.trim().replace(/^W\//u, '')).some((t) => t === '*' || t === etag);
}

/** The SHA-1 in an OC-Checksum header, or null. */
const checksumOf = (header) => { const m = /(?:^|[\s,])SHA1:([0-9a-f]{40})\b/iu.exec(header || ''); return m ? m[1].toLowerCase() : null; };

/** A stream not read after all, closed; an error it may still have (the file gone) is nobody's. */
const drop = (stream) => { stream.on('error', () => {}); stream.destroy(); };

/** Folders a synced file may be in: the library's own, a _media folder of one, the trash. */
const folderOk = (d) => d === '' || d === '.moshe' || isGroupDir(d) || d === 'Projects' || d === TRASH || d.startsWith(TRASH + '/')
  || syncableMedia(`${d}/x`);

export class Dav {
  constructor(root, { onChange = () => {} } = {}) {
    this.storage = new NodeStorage(root);
    this.files = new Files(root);
    this.onChange = onChange;
    this._lock = Promise.resolve();
    this._hashes = new Map();    // picture path -> {size, mtime, sha1, etag}, while its size and time stay the same
  }

  /** One write at a time: the check against If-Match and the write that depends on it are one step. */
  _serial(fn) {
    const p = this._lock.then(fn);
    this._lock = p.catch(() => {});
    return p;
  }

  async _files() {
    const listing = await this.storage.list();
    const files = listing.files.filter(syncable);
    const media = new Set(listing.files.filter(syncableMedia));
    const texts = await this.storage.readMany(files);
    const out = new Map();
    files.forEach((p, i) => { if (texts[i]) out.set(p, texts[i].text.replace(/\r\n?/gu, '\n')); });
    const dirs = new Set(['']);
    for (const p of [...out.keys(), ...media]) {
      const parts = p.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    }
    for (const d of listing.dirs) if (folderOk(d)) dirs.add(d);
    for (const p of this._hashes.keys()) if (!media.has(p)) this._hashes.delete(p);
    return { files: out, media, dirs };
  }

  async _stat(rel) {
    try {
      const st = await fs.stat(join(this.files.root, ...rel.split('/')));
      return st.isFile() ? { size: st.size, mtime: st.mtimeMs } : null;
    } catch { return null; }
  }

  /** A picture's size, time and SHA-1 (hashed again only when the first two change),
   *  or null if it is not there; `tooBig`, with no SHA-1, past what a sync carries. */
  async _media(rel) {
    if (!syncableMedia(rel)) return null;
    for (let tries = 0; tries < 3; tries++) {
      const st = await this._stat(rel);
      if (!st) return null;
      const known = this._hashes.get(rel);
      if (known && known.size === st.size && known.mtime === st.mtime) return known;
      if (st.size > MAX_MEDIA) return { ...st, etag: `"${st.size.toString(16)}-${Math.round(st.mtime).toString(16)}"`, tooBig: true };
      let r;
      try { r = await this.files.raw(rel); } catch { return null; }
      const h = createHash('sha1');
      let size = 0;
      try { for await (const chunk of r.stream) { h.update(chunk); size += chunk.length; } } catch { continue; }
      const after = await this._stat(rel);
      if (!after) return null;
      if (size !== st.size || r.size !== st.size || r.mtime !== st.mtime || after.size !== st.size || after.mtime !== st.mtime) continue;   // changed while it was read
      const sha = h.digest('hex');
      const info = { ...st, sha1: sha, etag: `"${sha}"` };
      this._hashes.set(rel, info);
      return info;
    }
    return null;
  }

  async handle(method, rel, headers, readBody) {
    rel = rel.replace(/\/+$/u, '');
    if (rel.split('/').some((p) => p === '..' || p === '.')) return { status: 400, body: 'bad path' };
    switch (method) {
      case 'OPTIONS': return { status: 200, headers: { DAV: '1', Allow: 'OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL' } };
      case 'PROPFIND': return this.propfind(rel, headers.depth);
      case 'GET': case 'HEAD': return this.get(rel, method === 'HEAD');
      case 'PUT': {
        // the body first, outside the lock: a photo coming slowly from a phone holds up no one
        let raw;
        try { raw = await readBody(); } catch (e) { if (e && e.status === 413) return { status: 413, body: 'too large' }; throw e; }
        return this._serial(() => this.put(rel, headers, raw));
      }
      case 'DELETE': return this._serial(() => this.remove(rel, headers));
      case 'MKCOL': return this._serial(() => this.mkcol(rel));
      default: return { status: 405, headers: { Allow: 'OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL' }, body: 'not supported here' };
    }
  }

  async propfind(rel, depthHeader) {
    const depth = depthHeader === '0' ? 0 : depthHeader === '1' ? 1 : Infinity;
    const { files, media, dirs } = await this._files();
    const entries = [];
    const mediaEntry = async (p) => {
      const m = await this._media(p);
      if (!m || m.tooBig) return;
      entries.push(`<d:response><d:href>${esc(hrefOf(p, false))}</d:href><d:propstat><d:prop>`
        + `<d:resourcetype/><d:getetag>${esc(m.etag)}</d:getetag>`
        + `<d:getcontentlength>${m.size}</d:getcontentlength>`
        + `<d:getcontenttype>${mediaType(p)}</d:getcontenttype>`
        + `<d:getlastmodified>${new Date(m.mtime).toUTCString()}</d:getlastmodified>`
        + `<d:displayname>${esc(p.split('/').pop())}</d:displayname>`
        + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>');
    };
    const fileEntry = (p) => {
      const text = files.get(p);
      entries.push(`<d:response><d:href>${esc(hrefOf(p, false))}</d:href><d:propstat><d:prop>`
        + `<d:resourcetype/><d:getetag>${esc(etagOf(text))}</d:getetag>`
        + `<d:getcontentlength>${new TextEncoder().encode(text).length}</d:getcontentlength>`
        + `<d:getcontenttype>${typeOf(p)}</d:getcontenttype>`
        + `<d:displayname>${esc(p.split('/').pop())}</d:displayname>`
        + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>');
    };
    const dirEntry = (d) => {
      entries.push(`<d:response><d:href>${esc(hrefOf(d, true))}</d:href><d:propstat><d:prop>`
        + `<d:resourcetype><d:collection/></d:resourcetype><d:displayname>${esc(d.split('/').pop() || 'dav')}</d:displayname>`
        + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>');
    };
    if (files.has(rel)) fileEntry(rel);
    else if (media.has(rel)) {
      await mediaEntry(rel);
      if (!entries.length) return { status: 404, body: 'not found' };
    } else if (dirs.has(rel)) {
      dirEntry(rel);
      if (depth > 0) {
        const under = (p) => (rel === '' ? p : p.startsWith(rel + '/') ? p.slice(rel.length + 1) : null);
        const within = (p) => { const u = under(p); return u !== null && u !== '' && (depth === Infinity || !u.includes('/')); };
        for (const d of [...dirs].sort()) if (within(d)) dirEntry(d);
        for (const p of [...files.keys()].sort()) if (within(p)) fileEntry(p);
        for (const p of [...media].sort()) if (within(p)) await mediaEntry(p);
      }
    } else return { status: 404, body: 'not found' };
    return {
      status: 207,
      headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      body: `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus xmlns:d="DAV:">${entries.join('')}</d:multistatus>\n`,
    };
  }

  async _current(rel) {
    if (!syncable(rel)) return undefined;
    const r = await this.storage.read(rel);
    return r ? r.text.replace(/\r\n?/gu, '\n') : undefined;
  }

  async get(rel, head) {
    if (syncableMedia(rel)) return this.getMedia(rel, head);
    const text = await this._current(rel);
    if (text === undefined) return { status: 404, body: 'not found' };
    return {
      status: 200,
      headers: { 'Content-Type': `${typeOf(rel)}; charset=utf-8`, ETag: etagOf(text) },
      body: head ? undefined : text,
      length: new TextEncoder().encode(text).length,
    };
  }

  /** A picture as it is, streamed from the folder (files.raw). */
  async getMedia(rel, head) {
    for (let tries = 0; tries < 3; tries++) {
      const m = await this._media(rel);
      if (!m) return { status: 404, body: 'not found' };
      if (m.tooBig) return { status: 403, body: 'too large for a sync to carry' };
      let r;
      try { r = await this.files.raw(rel); } catch { return { status: 404, body: 'not found' }; }
      r.stream.on('error', () => {});                         // gone meanwhile: the answer is cut short, and the device tries again
      if (r.size !== m.size || r.mtime !== m.mtime) { drop(r.stream); continue; }     // changed meanwhile
      if (head) drop(r.stream);
      return {
        status: 200,
        headers: { 'Content-Type': mediaType(rel), ETag: m.etag, 'OC-Checksum': `SHA1:${m.sha1}`, 'Last-Modified': new Date(m.mtime).toUTCString() },
        stream: head ? undefined : r.stream,
        length: r.size,
      };
    }
    return { status: 503, headers: { 'Retry-After': '5' }, body: 'it keeps changing; try again' };
  }

  static precondition(current, headers) {
    return Dav.preconditionTag(current === undefined ? null : etagOf(current), headers);
  }

  static preconditionTag(etag, headers) {
    if (headers['if-match'] !== undefined && (etag === null || !listed(headers['if-match'], etag))) return false;
    if (headers['if-none-match'] !== undefined && etag !== null && listed(headers['if-none-match'], etag)) return false;
    return true;
  }

  async put(rel, headers, raw) {
    if (syncableMedia(rel)) return this.putMedia(rel, headers, raw);
    if (!syncable(rel)) return { status: 403, body: 'only the sheets, the pictures and the library\'s own settings are kept here' };
    if (raw.length > MAX_FILE) return { status: 413, body: 'too large for a sheet' };
    const text = new TextDecoder('utf-8', { fatal: false }).decode(raw).replace(/\r\n?/gu, '\n');
    const current = await this._current(rel);
    if (!Dav.precondition(current, headers)) return { status: 412, body: 'the file here changed; fetch it and merge again' };
    await this.storage.write(rel, text);
    this.onChange([rel]);
    return { status: current === undefined ? 201 : 204, headers: { ETag: etagOf(text) } };
  }

  /** A picture, whole: written (files.writeRaw) only if its bytes are the ones the device hashed. */
  async putMedia(rel, headers, raw) {
    if (raw.length > MAX_MEDIA) return { status: 413, body: 'too large for a sync to carry' };
    const sha = createHash('sha1').update(raw).digest('hex');
    const said = checksumOf(headers['oc-checksum']);
    if (said && said !== sha) return { status: 400, body: 'the picture came damaged: its bytes are not the ones sent' };
    const current = await this._media(rel);
    if (!Dav.preconditionTag(current ? current.etag : null, headers)) return { status: 412, body: 'the picture here changed; fetch it first' };
    const { mtime } = await this.files.writeRaw(rel, raw);
    const info = { size: raw.length, mtime, sha1: sha, etag: `"${sha}"` };
    this._hashes.set(rel, info);
    this.onChange([rel]);
    return { status: current ? 204 : 201, headers: { ETag: info.etag } };
  }

  async remove(rel, headers) {
    if (syncableMedia(rel)) {
      const current = await this._media(rel);
      if (!current) return { status: 404, body: 'not found' };
      if (!Dav.preconditionTag(current.etag, headers)) return { status: 412, body: 'the picture here changed; fetch it first' };
      await this.files.remove(rel);
      this._hashes.delete(rel);
      this.onChange([rel]);
      return { status: 204 };
    }
    const current = await this._current(rel);
    if (current === undefined) return { status: 404, body: 'not found' };
    if (!Dav.precondition(current, headers)) return { status: 412, body: 'the file here changed; fetch it and merge again' };
    await this.storage.remove(rel);
    this.onChange([rel]);
    return { status: 204 };
  }

  async mkcol(rel) {
    if (!rel || !folderOk(rel)) return { status: 403, body: 'not a folder the library has' };
    const { files, media, dirs } = await this._files();
    if (files.has(rel) || media.has(rel) || dirs.has(rel)) return { status: 405, body: 'already there' };
    await this.storage.mkdir(rel);
    return { status: 201 };
  }
}
