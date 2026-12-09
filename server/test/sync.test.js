// Two devices, each with its own copy of the library, kept in step with the
// server over WebDAV (engine/src/webdav.js against server/src/dav.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { MemoryStorage } from '../../engine/src/storage.js';
import { Store } from '../../engine/src/store.js';
import { WebDavSync } from '../../engine/src/webdav.js';

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'moshe-sync-'));
  mkdirSync(join(root, 'Notes', 'Blog'), { recursive: true });
  writeFileSync(join(root, 'Notes', 'Blog', 'Post.md'), '# A post\nOne.\nTwo.\nThree.\n');
  const app = await createApp({ root, authFile: join(root, '..', `${root.split('/').pop()}-auth.json`), watch: false, backupEvery: 0 });
  app.auth.setPassword('long enough password');
  const token = app.auth.addToken('Phone');
  const addr = await app.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${addr.port}/dav/`;
  const device = async () => {
    const store = await Store.open(new MemoryStorage());
    return { store, sync: new WebDavSync(store, { url, token }) };
  };
  return { root, app, url, token, device };
}

test('a new device gets the whole library; its changes reach the server and the other device', async () => {
  const { root, app, device } = await setup();
  try {
    const a = await device(), b = await device();
    await a.sync.sync();
    assert.equal(a.store.text('Notes/Blog/Post.md'), '# A post\nOne.\nTwo.\nThree.\n');
    const p = a.store.createSheet('Notes/Blog', { text: '# From the phone\nWritten on the bus.\n' });
    a.store.setFavorite(p, true);
    await a.sync.sync();
    assert.equal(readFileSync(join(root, p), 'utf8'), '# From the phone\nWritten on the bus.\n');
    await b.sync.sync();
    assert.equal(b.store.text(p), '# From the phone\nWritten on the bus.\n');
    assert.equal(b.store.sheetInfo(p).favorite, true, 'the folder\'s settings came too');
  } finally { await app.close(); }
});

test('the same sheet changed on both devices: merged, and both end the same', async () => {
  const { root, app, device } = await setup();
  try {
    const a = await device(), b = await device();
    await a.sync.sync(); await b.sync.sync();
    a.store.saveSheet('Notes/Blog/Post.md', '# A post\nOne, from A.\nTwo.\nThree.\n', '# A post\nOne.\nTwo.\nThree.\n');
    b.store.saveSheet('Notes/Blog/Post.md', '# A post\nOne.\nTwo.\nThree, from B.\n', '# A post\nOne.\nTwo.\nThree.\n');
    // and someone edits the server's copy in Obsidian meanwhile
    writeFileSync(join(root, 'Notes', 'Blog', 'Post.md'), '# A post, retitled\nOne.\nTwo.\nThree.\n');
    for (let i = 0; i < 3; i++) { await a.sync.sync(); await b.sync.sync(); }
    const want = '# A post, retitled\nOne, from A.\nTwo.\nThree, from B.\n';
    assert.equal(a.store.text('Notes/Blog/Post.md'), want);
    assert.equal(b.store.text('Notes/Blog/Post.md'), want);
    assert.equal(readFileSync(join(root, 'Notes', 'Blog', 'Post.md'), 'utf8'), want);
    // an order changed on one, a colour on the other: both kept
    a.store.createSheet('Notes/Blog', { text: '# Second\n' });
    await a.sync.sync(); await b.sync.sync();
    const order = b.store.sheetsIn('Notes/Blog').map((x) => x.split('/').pop()).reverse();
    b.store.reorderSheets('Notes/Blog', order);
    a.store.editGroup('Notes/Blog', { color: 'red' });
    for (let i = 0; i < 2; i++) { await a.sync.sync(); await b.sync.sync(); }
    assert.deepEqual(a.store.sheetsIn('Notes/Blog'), b.store.sheetsIn('Notes/Blog'));
    assert.deepEqual(a.store.sheetsIn('Notes/Blog').map((x) => x.split('/').pop()), order);
    assert.equal(b.store.sget('Notes/Blog', 'color'), 'red');
    // deleted on one: deleted on the other
    a.store.trashSheet('Notes/Blog/Second.md');
    for (let i = 0; i < 2; i++) { await a.sync.sync(); await b.sync.sync(); }
    assert.equal(b.store.exists('Notes/Blog/Second.md'), false);
    assert.equal(b.store.trash().length, 1, 'and it is in the trash there too');
  } finally { await app.close(); }
});

// ---------------------------------------------------------------- pictures
const picture = (seed, n = 4000) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 131 + seed * 17 + (i >> 3)) & 255; b[0] = 0xff; b[1] = 0xd8; return b; };
const sha = (b) => createHash('sha1').update(b).digest('hex');
const same = (a, b) => !!a && !!b && Buffer.from(a).equals(Buffer.from(b));
async function round(d) { const out = await d.sync.sync(); return { out, pics: await out.pictures }; }
async function addPicture(d, path, bytes) { await d.store.storage.writeRaw(path, new Blob([bytes])); d.store.noteFile(path); }

test('pictures go both ways as the same bytes, after the text; one deleted is deleted everywhere', async () => {
  const { root, app, device } = await setup();
  try {
    mkdirSync(join(root, 'Notes', 'Blog', '_media'), { recursive: true });
    writeFileSync(join(root, 'Notes', 'Blog', '_media', 'Desk.png'), picture(1));
    writeFileSync(join(root, 'Notes', 'Blog', '_media', '.DS_Store'), 'not the library\'s');
    const a = await device(), b = await device();
    const first = await round(a);
    assert.deepEqual(first.pics.taken, ['Notes/Blog/_media/Desk.png']);
    assert.ok(same(await a.store.storage.readBytes('Notes/Blog/_media/Desk.png'), picture(1)));
    assert.equal(await a.store.storage.readBytes('Notes/Blog/_media/.DS_Store'), null);

    await addPicture(a, 'Notes/Blog/_media/Bus.jpg', picture(2, 120000));
    await addPicture(a, 'Projects/Novel/Part One/_media/Map.png', picture(3));
    assert.deepEqual((await round(a)).pics.sent, ['Notes/Blog/_media/Bus.jpg', 'Projects/Novel/Part One/_media/Map.png']);
    assert.ok(same(readFileSync(join(root, 'Notes', 'Blog', '_media', 'Bus.jpg')), picture(2, 120000)));
    assert.ok(same(readFileSync(join(root, 'Projects', 'Novel', 'Part One', '_media', 'Map.png')), picture(3)));
    await round(b);
    for (const p of ['Notes/Blog/_media/Desk.png', 'Notes/Blog/_media/Bus.jpg', 'Projects/Novel/Part One/_media/Map.png']) {
      assert.ok(same(await b.store.storage.readBytes(p), await a.store.storage.readBytes(p)), p);
    }

    b.store.removePicture('Notes/Blog/_media/Bus.jpg');
    rmSync(join(root, 'Notes', 'Blog', '_media', 'Desk.png'));                     // and one deleted at the server
    assert.deepEqual((await round(b)).pics.deleted, ['Notes/Blog/_media/Bus.jpg', 'Notes/Blog/_media/Desk.png']);
    assert.ok(!existsSync(join(root, 'Notes', 'Blog', '_media', 'Bus.jpg')));
    assert.deepEqual((await round(a)).pics.deleted, ['Notes/Blog/_media/Bus.jpg', 'Notes/Blog/_media/Desk.png']);
    assert.ok(!a.store.exists('Notes/Blog/_media/Bus.jpg') && !a.store.exists('Notes/Blog/_media/Desk.png'));
    assert.ok(existsSync(join(root, 'Notes', 'Blog', '_media', '.DS_Store')), 'what the sync does not carry is left alone');
  } finally { await app.close(); }
});

test('the server offers a picture with its SHA-1 as its etag, and takes one only as the bytes the device hashed', async () => {
  const { root, app, url, token } = await setup();
  try {
    mkdirSync(join(root, 'Notes', '_media'), { recursive: true });
    writeFileSync(join(root, 'Notes', '_media', 'a.png'), picture(4));
    const auth = { Authorization: `Bearer ${token}` };
    const list = await (await fetch(url + 'Notes/_media/', { method: 'PROPFIND', headers: { ...auth, Depth: '1' } })).text();
    assert.match(list, new RegExp(`<d:getetag>&quot;${sha(picture(4))}&quot;</d:getetag><d:getcontentlength>${picture(4).length}</d:getcontentlength>`, 'u'));
    assert.match(list, /<d:getlastmodified>/u);
    const got = await fetch(url + 'Notes/_media/a.png', { headers: auth });
    assert.equal(got.headers.get('oc-checksum'), `SHA1:${sha(picture(4))}`);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.ok(same(new Uint8Array(await got.arrayBuffer()), picture(4)));

    const put = (path, body, headers) => fetch(url + path, { method: 'PUT', body, headers: { ...auth, ...headers } });
    // what a shell that read the photo as text would send: refused, and nothing written
    const mangled = new TextEncoder().encode(new TextDecoder().decode(picture(5)));
    assert.equal((await put('Notes/_media/b.jpg', mangled, { 'OC-Checksum': `SHA1:${sha(picture(5))}`, 'If-None-Match': '*' })).status, 400);
    assert.equal((await put('Notes/_media/b.jpg', '', { 'OC-Checksum': `SHA1:${sha(picture(5))}`, 'If-None-Match': '*' })).status, 400);
    assert.ok(!existsSync(join(root, 'Notes', '_media', 'b.jpg')));
    const ok = await put('Notes/_media/b.jpg', picture(5), { 'OC-Checksum': `SHA1:${sha(picture(5))}`, 'If-None-Match': '*' });
    assert.equal(ok.status, 201);
    assert.equal(ok.headers.get('etag'), `"${sha(picture(5))}"`);
    assert.equal((await put('Notes/_media/b.jpg', picture(6), { 'If-Match': '"stale"' })).status, 412);
    assert.equal((await fetch(url + 'Notes/_media/b.jpg', { method: 'DELETE', headers: { ...auth, 'If-Match': '"stale"' } })).status, 412);
    assert.ok(same(readFileSync(join(root, 'Notes', '_media', 'b.jpg')), picture(5)));
    // a _media folder may be made; another folder starting with _ may not, nor a file put in one
    assert.equal((await fetch(url + 'Notes/Blog/_media/', { method: 'MKCOL', headers: auth })).status, 201);
    assert.equal((await fetch(url + 'Notes/_drafts/', { method: 'MKCOL', headers: auth })).status, 403);
    assert.equal((await put('Notes/_drafts/a.png', picture(7), {})).status, 403);
  } finally { await app.close(); }
});

test('a shell that would carry a photo as text never damages one: the server refuses it, and it waits', async () => {
  const { root, app, url, token } = await setup();
  try {
    // an older shell: the body sent as text, the answer read as text
    const asText = async (u, init = {}) => {
      const body = init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : init.body;
      const r = await fetch(u, { ...init, body });
      return new Response(r.status === 204 ? null : await r.text(), { status: r.status, headers: r.headers });
    };
    const store = await Store.open(new MemoryStorage());
    const sync = new WebDavSync(store, { url, token, fetch: asText });
    mkdirSync(join(root, 'Notes', '_media'), { recursive: true });
    writeFileSync(join(root, 'Notes', '_media', 'There.png'), picture(8));
    await store.storage.writeRaw('Notes/_media/Here.jpg', new Blob([picture(9)]));
    store.noteFile('Notes/_media/Here.jpg');
    const out = await sync.sync();
    const pics = await out.pictures;
    assert.deepEqual(pics.waiting.sort(), ['Notes/_media/Here.jpg', 'Notes/_media/There.png']);
    assert.ok(!existsSync(join(root, 'Notes', '_media', 'Here.jpg')), 'nothing damaged reached the server');
    assert.equal(await store.storage.readBytes('Notes/_media/There.png'), null, 'nor the phone');
  } finally { await app.close(); }
});

test('one picture replaced on two devices: both versions kept, the newer under its name', async () => {
  const { root, app, device } = await setup();
  try {
    const a = await device(), b = await device();
    await addPicture(a, 'Notes/Blog/_media/Photo.jpg', picture(10));
    await round(a); await round(b);
    await addPicture(b, 'Notes/Blog/_media/Photo.jpg', picture(11));      // replaced on B…
    await round(b);
    await addPicture(a, 'Notes/Blog/_media/Photo.jpg', picture(12));      // …and on A, which has no times in its listing: A's counts as now
    const { pics } = await round(a);
    assert.deepEqual(pics.kept, ['Notes/Blog/_media/Photo (older).jpg']);
    await round(b);
    for (const d of [a, b]) {
      assert.ok(same(await d.store.storage.readBytes('Notes/Blog/_media/Photo.jpg'), picture(12)));
      assert.ok(same(await d.store.storage.readBytes('Notes/Blog/_media/Photo (older).jpg'), picture(11)));
    }
    assert.ok(same(readFileSync(join(root, 'Notes', 'Blog', '_media', 'Photo (older).jpg')), picture(11)));
  } finally { await app.close(); }
});

test('a group put in the Trash takes its pictures along, and they come back with it on another device', async () => {
  const { root, app, device } = await setup();
  try {
    const a = await device(), b = await device();
    await addPicture(a, 'Notes/Blog/_media/Desk.png', picture(13));
    await round(a); await round(b);
    const trashed = a.store.trashGroup('Notes/Blog');
    await round(a);
    assert.ok(same(readFileSync(join(root, ...`${trashed}/_media/Desk.png`.split('/'))), picture(13)), 'in the server\'s trash');
    assert.ok(!existsSync(join(root, 'Notes', 'Blog', '_media', 'Desk.png')));
    await round(b);
    assert.ok(!b.store.exists('Notes/Blog/_media/Desk.png'));
    const back = b.store.restore(b.store.trash().find((t) => t.path === trashed).path);   // Notes/Blog, or Notes/Blog 2 beside its empty folder
    await round(b);
    assert.ok(same(readFileSync(join(root, ...`${back}/_media/Desk.png`.split('/'))), picture(13)));
    await round(a);
    assert.ok(same(await a.store.storage.readBytes(`${back}/_media/Desk.png`), picture(13)), 'and on the device that trashed it');
    assert.equal(a.store.text(`${back}/Post.md`), '# A post\nOne.\nTwo.\nThree.\n');
  } finally { await app.close(); }
});
