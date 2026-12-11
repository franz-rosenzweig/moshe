// Pictures over the built-in sync (webdav.js): carried as bytes, whole, after
// the text; a deletion carried like a sheet's; two different pictures under one
// name both kept. Against a WebDAV server in memory that behaves like Nextcloud
// (etags that say nothing of the content, 409 for a folder not there yet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStorage, fetchBytes } from '../src/storage.js';
import { NodeStorage } from '../src/storage-node.js';
import { BridgeStorage, fromBase64, toBase64 } from '../src/storage-bridge.js';
import { MAX_MEDIA, Store, syncable, syncableMedia } from '../src/store.js';
import { sha1, sha1Bytes } from '../src/sha1.js';
import { MEDIA_STATE, WebDavSync } from '../src/webdav.js';

const hex = (b) => createHash('sha1').update(b).digest('hex');
/** Bytes no UTF-8 decoder would leave alone. */
const picture = (seed, n = 3000) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 131 + seed * 17 + (i >> 3)) & 255; b[0] = 0xff; b[1] = 0xd8; return b; };
const same = (a, b) => !!a && !!b && a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

/** MemoryStorage with modification times in its listing, on a clock the test sets, as the shells' are. */
class TimedStorage extends MemoryStorage {
  constructor(files) { super(files); this.clock = Date.UTC(2026, 11, 9, 12); this.reads = []; }
  async list() { const l = await super.list(); return { ...l, mtimes: Object.fromEntries([...this.files].map(([p, f]) => [p, f.mtime])) }; }
  async readBytes(path, max) { this.reads.push(path); return super.readBytes(path, max); }
}

/** A WebDAV folder in memory: PROPFIND (Depth 1), GET, PUT, DELETE, MKCOL, with If-Match. */
function fakeDav({ hold = null } = {}) {
  const files = new Map();               // path -> {bytes, etag, modified}
  const dirs = new Set(['']);
  const log = [];
  let n = 0;
  const parentsOf = (p) => { const parts = p.split('/'); return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/')); };
  const put = (p, bytes, modified = Date.now()) => {
    for (const d of parentsOf(p)) dirs.add(d);
    files.set(p, { bytes: bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes), etag: `"e${++n}"`, modified });
  };
  const listed = (h, etag) => String(h).split(',').map((s) => s.trim()).some((t) => t === '*' || t === etag);
  async function fetch(url, init = {}) {
    const method = init.method || 'GET', h = init.headers || {};
    const rel = decodeURIComponent(new URL(url).pathname.replace(/^\/dav\/?/u, '')).replace(/\/+$/u, '');
    log.push(`${method} ${rel}`);
    if (hold) await hold(method, rel);
    const f = files.get(rel);
    if (method === 'PROPFIND') {
      if (!dirs.has(rel)) return new Response('', { status: 404 });
      const kids = (p) => p !== rel && (rel === '' ? !p.includes('/') : p.startsWith(rel + '/') && !p.slice(rel.length + 1).includes('/'));
      const href = (p, dir) => '/dav/' + p.split('/').filter(Boolean).map(encodeURIComponent).join('/') + (dir && p ? '/' : '');
      let xml = `<d:response><d:href>${href(rel, true)}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
      for (const d of dirs) if (d && kids(d)) xml += `<d:response><d:href>${href(d, true)}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
      for (const [p, x] of files) if (kids(p)) xml += `<d:response><d:href>${href(p, false)}</d:href><d:propstat><d:prop><d:resourcetype/><d:getetag>${x.etag.replace(/"/gu, '&quot;')}</d:getetag><d:getcontentlength>${x.length ?? x.bytes.length}</d:getcontentlength><d:getlastmodified>${new Date(x.modified).toUTCString()}</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
      return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${xml}</d:multistatus>`, { status: 207 });
    }
    if (method === 'GET') {
      if (!f) return new Response('', { status: 404 });
      return new Response(f.bytes, { status: 200, headers: { ETag: f.etag, ...(f.checksum ? { 'OC-Checksum': `SHA1:${f.checksum}` } : {}) } });
    }
    const current = f ? f.etag : null;
    if (h['If-Match'] !== undefined && (current === null || !listed(h['If-Match'], current))) return new Response('', { status: 412 });
    if (h['If-None-Match'] !== undefined && current !== null && listed(h['If-None-Match'], current)) return new Response('', { status: 412 });
    if (method === 'PUT') {
      if (rel.includes('/') && !dirs.has(rel.slice(0, rel.lastIndexOf('/')))) return new Response('', { status: 409 });
      const bytes = init.body instanceof Uint8Array ? init.body : new TextEncoder().encode(String(init.body ?? ''));
      const said = /SHA1:([0-9a-f]{40})/u.exec(h['OC-Checksum'] || '');
      if (said && said[1] !== hex(bytes)) return new Response('', { status: 400 });
      put(rel, bytes.slice());
      return new Response(null, { status: f ? 204 : 201, headers: { ETag: files.get(rel).etag } });
    }
    if (method === 'DELETE') {
      if (!f) return new Response('', { status: 404 });
      files.delete(rel);
      return new Response(null, { status: 204 });
    }
    if (method === 'MKCOL') {
      if (dirs.has(rel)) return new Response('', { status: 405 });
      dirs.add(rel);
      return new Response(null, { status: 201 });
    }
    return new Response('', { status: 405 });
  }
  return { fetch, files, dirs, log, put };
}

async function device(dav, storage = new TimedStorage()) {
  const store = await Store.open(storage, { onWriteError: () => {} });
  const sync = new WebDavSync(store, { url: 'http://dav.test/dav/', fetch: dav.fetch });
  const round = async () => { const out = await sync.sync(); return { out, pics: await out.pictures }; };
  /** A picture added the way the page adds one (frontend/src/lib/pictures.js). */
  const add = async (path, bytes) => { await storage.writeRaw(path, new Blob([bytes])); store.noteFile(path); };
  return { store, storage, sync, round, add };
}

test('what a sync carries as bytes: the files in a group\'s _media (in the trash too), and nothing else', () => {
  for (const p of ['Notes/_media/a.png', 'Notes/Blog/_media/b.JPG', 'Projects/Novel/_media/c.heic', 'Projects/Novel/Part One/_media/old/d.png',
    'Notes/_media/Ink.excalidraw.md', 'Projects/Novel/Extras/Templates/_media/e.svg', '.moshe/trash/Blog/_media/a.png',
    '.moshe/trash/Novel/Part One/_media/b.jpg']) assert.ok(syncableMedia(p), p);
  for (const p of ['_media/a.png', 'Projects/_media/a.png', 'Notes/_media', 'Notes/_media/.DS_Store', 'Notes/_media/a.png.moshe-tmp',
    'Notes/_media/~syncthing~a.png.tmp', 'Notes/_media/a.sync-conflict-20261209-101500-ABCDEFG.png', '.moshe/trash/_media/a.png',
    '.moshe/conflicts/Blog/_media/a.png', '.moshe/trash/.x/_media/a.png', 'Notes/.hidden/_media/a.png', 'Notes/_drafts/_media/a.png',
    'Notes/Blog/a.png', 'Notes/Blog/Post.md']) assert.ok(!syncableMedia(p), p);
  assert.ok(!syncable('Notes/_media/a.png'), 'never as text');
  assert.ok(!syncable('Notes/_media/Ink.excalidraw.md'));
});

test('SHA-1 of bytes is the one everyone else works out, and of text as before', () => {
  for (const b of [new Uint8Array(0), picture(1), picture(2, 70000), new Uint8Array([0xff, 0xfe, 0, 0xc3])]) assert.equal(sha1Bytes(b), hex(b));
  assert.equal(sha1('שלום, Gregor'), hex(Buffer.from('שלום, Gregor', 'utf8')));
});

test('storages read and write bytes as they are: in memory, on disk, and from where the page loads them', async () => {
  const b = picture(3);
  for (const s of [new MemoryStorage(), new NodeStorage(mkdtempSync(join(tmpdir(), 'moshe-bytes-')))]) {
    await s.writeRaw('Notes/_media/a.jpg', new Blob([b]));
    assert.ok(same(await s.readBytes('Notes/_media/a.jpg'), b));
    assert.equal(await s.readBytes('Notes/_media/none.jpg'), null);
    await assert.rejects(s.readBytes('Notes/_media/a.jpg', 100), { code: 'EFBIG' });
  }
  const served = (body, status = 200, headers = {}) => async () => new Response(body, { status, headers });
  assert.ok(same(await fetchBytes('/_library/a.jpg', Infinity, served(b)), b));
  assert.equal(await fetchBytes('/_library/a.jpg', Infinity, served('', 404)), null);
  await assert.rejects(fetchBytes('/_library/a.jpg', 10, served(b, 200, { 'Content-Length': String(b.length) })), { code: 'EFBIG' });
  const stream = () => new ReadableStream({ start(c) { c.enqueue(b.slice(0, 1000)); c.enqueue(b.slice(1000)); c.close(); } });
  await assert.rejects(fetchBytes('/_library/a.jpg', 1500, async () => new Response(stream())), { code: 'EFBIG' }, 'stops reading past the limit, said or not');
  assert.ok(same(await fetchBytes('/_library/a.jpg', Infinity, async () => new Response(stream())), b));
});

test('the shells\' fetch carries a picture as base64 both ways, and asks for longer', async () => {
  const b = picture(4, 100000);
  let asked;
  const bridge = new BridgeStorage(async (msg) => {
    asked = msg.args;
    return { ok: { status: 200, headers: { etag: '"x"' }, ...(msg.args.base64 ? { bodyBase64: toBase64(b) } : { body: 'שלום' }) } };
  });
  const f = bridge.httpFetch();
  const r = await f('https://moshe.example/dav/Notes/_media/a.jpg', { method: 'PUT', body: b, headers: { 'OC-Checksum': 'SHA1:…' }, timeout: 300 });
  assert.ok(same(fromBase64(asked.bodyBase64), b), 'the bytes, as base64');
  assert.equal(asked.body, null);
  assert.equal(asked.timeout, 300);
  assert.equal(await r.text(), 'שלום', 'a text answer as before');
  const g = await f('https://moshe.example/dav/Notes/_media/a.jpg', { method: 'GET', binary: true });
  assert.equal(asked.base64, true);
  assert.ok(same(new Uint8Array(await g.arrayBuffer()), b), 'and a picture\'s answer as bytes');
  await f('https://moshe.example/dav/Notes/A.md', { method: 'PUT', body: '# A\n' });
  assert.equal(asked.body, '# A\n');
  assert.equal(asked.bodyBase64, undefined);
});

test('a picture added on either side reaches the other as the same bytes; one deleted is deleted on both', async () => {
  const dav = fakeDav();
  const phone = await device(dav);
  dav.put('Notes/Blog/Post.md', '# A post\n![](_media/Desk.png)\n');
  dav.put('Notes/Blog/_media/Desk.png', picture(5));
  await phone.round();
  assert.ok(same(await phone.storage.readBytes('Notes/Blog/_media/Desk.png'), picture(5)));
  assert.equal(phone.store.picture('Notes/Blog/_media/Desk.png').uses.length, 1, 'the store knows it at once');

  await phone.add('Notes/Blog/_media/Bus.jpg', picture(6, 9000));
  await phone.add('Projects/Novel/_media/Map.png', picture(7));        // a folder the server has not got yet: made
  const { pics } = await phone.round();
  assert.deepEqual(pics.sent.sort(), ['Notes/Blog/_media/Bus.jpg', 'Projects/Novel/_media/Map.png']);
  assert.ok(same(dav.files.get('Notes/Blog/_media/Bus.jpg').bytes, picture(6, 9000)));
  assert.ok(dav.log.includes('MKCOL Projects/Novel/_media'));

  // nothing changed: nothing read, nothing sent
  phone.storage.reads.length = 0;
  const before = dav.log.length;
  const again = await phone.round();
  assert.deepEqual([again.pics.sent, again.pics.taken, again.pics.waiting], [[], [], []]);
  assert.deepEqual(phone.storage.reads, [], 'a picture whose time is the one agreed is not read again');
  assert.ok(!dav.log.slice(before).some((l) => /^(PUT|GET) .*_media/u.test(l)));

  // deleted here: deleted there
  phone.store.removePicture('Notes/Blog/_media/Bus.jpg');
  assert.deepEqual((await phone.round()).pics.deleted, ['Notes/Blog/_media/Bus.jpg']);
  assert.ok(!dav.files.has('Notes/Blog/_media/Bus.jpg'));
  // deleted there: deleted here
  dav.files.delete('Projects/Novel/_media/Map.png');
  assert.deepEqual((await phone.round()).pics.deleted, ['Projects/Novel/_media/Map.png']);
  assert.equal(await phone.storage.readBytes('Projects/Novel/_media/Map.png'), null);
  assert.ok(!phone.store.exists('Projects/Novel/_media/Map.png'));
  const state = JSON.parse((await phone.storage.read(MEDIA_STATE)).text);
  assert.deepEqual(Object.keys(state.files), ['Notes/Blog/_media/Desk.png']);
  assert.equal(state.files['Notes/Blog/_media/Desk.png'].sha1, hex(picture(5)));
});

test('deleted on one side and replaced on the other: kept, as replaced', async () => {
  const dav = fakeDav();
  const phone = await device(dav);
  dav.put('Notes/_media/a.png', picture(8));
  dav.put('Notes/_media/b.png', picture(9));
  await phone.round();
  phone.store.removePicture('Notes/_media/a.png');
  dav.put('Notes/_media/a.png', picture(10));                          // replaced there
  dav.files.delete('Notes/_media/b.png');
  await phone.add('Notes/_media/b.png', picture(11));                  // replaced here
  const { pics } = await phone.round();
  assert.deepEqual(pics.taken, ['Notes/_media/a.png']);
  assert.deepEqual(pics.sent, ['Notes/_media/b.png']);
  assert.ok(same(await phone.storage.readBytes('Notes/_media/a.png'), picture(10)));
  assert.ok(same(dav.files.get('Notes/_media/b.png').bytes, picture(11)));
});

test('two different pictures under one name: the newer keeps it, the older is kept beside it, on both sides', async () => {
  for (const newer of ['there', 'here']) {
    const dav = fakeDav();
    const phone = await device(dav);
    dav.put('Notes/_media/Photo.jpg', picture(12));
    await phone.round();
    const t = Date.UTC(2026, 11, 9, 12);
    dav.put('Notes/_media/Photo.jpg', picture(13), newer === 'there' ? t + 3600e3 : t - 3600e3);
    phone.storage.clock = t;                                         // the phone's change, at noon
    await phone.add('Notes/_media/Photo.jpg', picture(14));
    const { pics } = await phone.round();
    const [win, lose] = newer === 'there' ? [picture(13), picture(14)] : [picture(14), picture(13)];
    assert.deepEqual(pics.kept, ['Notes/_media/Photo (older).jpg'], newer);
    for (const [path, bytes] of [['Notes/_media/Photo.jpg', win], ['Notes/_media/Photo (older).jpg', lose]]) {
      assert.ok(same(await phone.storage.readBytes(path), bytes), `${newer}: ${path} here`);
      assert.ok(same(dav.files.get(path).bytes, bytes), `${newer}: ${path} there`);
    }
    const quiet = await phone.round();
    assert.deepEqual([quiet.pics.sent, quiet.pics.taken, quiet.pics.kept], [[], [], []], 'and then all is still');
  }
});

test('the same picture on both sides with nothing agreed is agreed, not copied', async () => {
  const dav = fakeDav();
  dav.put('Notes/_media/a.png', picture(15));
  const phone = await device(dav);
  await phone.add('Notes/_media/a.png', picture(15));
  const { pics } = await phone.round();
  assert.deepEqual([pics.sent, pics.taken, pics.kept], [[], [], []]);
});

test('the text goes first: a slow photo holds up no sheet', async () => {
  let open;
  const gate = new Promise((r) => { open = r; });
  const dav = fakeDav({ hold: async (method, rel) => { if (method === 'PUT' && rel.includes('/_media/')) await gate; } });
  const phone = await device(dav);
  await phone.round();
  await phone.add('Notes/_media/Big.jpg', picture(16, 200000));
  const p = phone.store.createSheet('Notes', { text: '# On the bus\n![](_media/Big.jpg)\n' });
  const first = await phone.sync.sync();                               // resolves with the photo still on its way
  assert.deepEqual(first.sent.filter((x) => x.endsWith('.md')), [p]);
  assert.ok(dav.files.has(p) && !dav.files.has('Notes/_media/Big.jpg'));
  phone.store.saveSheet(p, '# On the bus\nAnd the train.\n![](_media/Big.jpg)\n', '# On the bus\n![](_media/Big.jpg)\n');
  const second = await phone.sync.sync();                              // another round of text, the photo still going
  assert.deepEqual(second.sent, [p]);
  assert.match(new TextDecoder().decode(dav.files.get(p).bytes), /And the train/u);
  open();
  const pics = await phone.sync.pictures();
  assert.deepEqual(pics.sent, ['Notes/_media/Big.jpg']);
  assert.ok(same(dav.files.get('Notes/_media/Big.jpg').bytes, picture(16, 200000)));
  const i = dav.log.indexOf('PUT Notes/_media/Big.jpg');
  assert.ok(dav.log.indexOf(`PUT ${p}`) < i, 'the sheet was sent before the photo');
});

test('a picture that comes damaged is not kept, and one too large to carry is left where it is', async () => {
  const dav = fakeDav();
  const phone = await device(dav);
  dav.put('Notes/_media/a.png', picture(17));
  dav.files.get('Notes/_media/a.png').checksum = hex(picture(18));   // the server says it is something else
  dav.put('Notes/_media/Film.mov', picture(19, 10));
  dav.files.get('Notes/_media/Film.mov').length = MAX_MEDIA + 1;    // listed as larger than a sync carries
  const { pics } = await phone.round();
  assert.deepEqual(pics.waiting, ['Notes/_media/a.png']);
  assert.equal(await phone.storage.readBytes('Notes/_media/a.png'), null);
  assert.ok(!dav.log.includes('GET Notes/_media/Film.mov'), 'never fetched');
  assert.ok(!phone.store.exists('Notes/_media/Film.mov'));
  delete dav.files.get('Notes/_media/a.png').checksum;
  assert.deepEqual((await phone.round()).pics.taken, ['Notes/_media/a.png'], 'and taken once it comes whole');
});

test('a picture replaced here while one came for it waits, and nothing of it is lost', async () => {
  let open = null, gate = null;
  const dav = fakeDav({ hold: async (method, rel) => { if (gate && method === 'GET' && rel === 'Notes/_media/a.png') await gate; } });
  const phone = await device(dav);
  dav.put('Notes/_media/a.png', picture(20));
  await phone.round();
  gate = new Promise((r) => { open = r; });
  dav.put('Notes/_media/a.png', picture(21), phone.storage.clock - 86400e3);   // a day before the phone's change
  const out = await phone.sync.sync();
  await new Promise((r) => setTimeout(r, 20));
  await phone.storage.writeRaw('Notes/_media/a.png', new Blob([picture(22)]));   // meanwhile, on the phone
  open(); gate = null;
  const pics = await out.pictures;
  assert.deepEqual(pics.waiting, ['Notes/_media/a.png']);
  assert.ok(same(await phone.storage.readBytes('Notes/_media/a.png'), picture(22)), 'the phone\'s is not overwritten');
  const next = await phone.round();
  assert.deepEqual(next.pics.kept, ['Notes/_media/a (older).png']);
  assert.ok(same(dav.files.get('Notes/_media/a.png').bytes, picture(22)), 'the newer, the phone\'s, keeps the name');
  assert.ok(same(dav.files.get('Notes/_media/a (older).png').bytes, picture(21)));
});

test('a storage that keeps no pictures (IndexedDB) syncs its text, and no pictures', async () => {
  const dav = fakeDav();
  dav.put('Notes/A.md', '# A\n');
  dav.put('Notes/_media/a.png', picture(23));
  const storage = new MemoryStorage();
  storage.readBytes = undefined;
  storage.writeRaw = undefined;
  const phone = await device(dav, storage);
  const { out, pics } = await phone.round();
  assert.deepEqual(out.taken, ['Notes/A.md']);
  assert.deepEqual(pics.taken, []);
  assert.ok(!dav.log.includes('GET Notes/_media/a.png'));
});
