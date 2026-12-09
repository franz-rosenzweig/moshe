// Pictures in sheets (media.js, and the store's side of them): found as
// Obsidian finds them, listed with the sheets that show them, and kept
// working when a sheet moves, a project is duplicated or a picture renamed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../src/storage.js';
import { Store } from '../src/store.js';
import { imageRefs, resolveImage, relativeHref, href, isSize } from '../src/media.js';
import { parseInline, parseLines, plainLine } from '../src/markup.js';

let clock = Date.UTC(2026, 11, 9, 12);
const now = () => (clock += 1000);
const PNG = 'png-bytes';

async function lib(files = {}) {
  const storage = new MemoryStorage(files);
  const store = await Store.open(storage, { now });
  return { storage, store };
}
const files = (list) => {
  const set = new Set(list);
  return { has: (p) => set.has(p), named: (n) => list.filter((f) => f.slice(f.lastIndexOf('/') + 1).toLowerCase() === n) };
};

test('the pictures a text shows: ![](…) and ![[…]], with where their addresses are', () => {
  const t = 'A ![Croissant](_media/Croissant%20(2).jpg "flaky") and ![[Pasted image 1.png|300]], ![[Kouign.jpg|At the bakery]], not ![[A Note]].';
  const r = imageRefs(t);
  assert.equal(r.length, 3);
  assert.deepEqual([r[0].url, r[0].alt, r[0].wiki], ['_media/Croissant%20(2).jpg', 'Croissant', false]);
  assert.equal(t.slice(r[0].urlFrom, r[0].urlTo), '_media/Croissant%20(2).jpg');
  assert.deepEqual([r[1].url, r[1].alt, r[1].wiki], ['Pasted image 1.png', '', true]);
  assert.equal(t.slice(r[1].urlFrom, r[1].urlTo), 'Pasted image 1.png');
  assert.deepEqual([r[2].url, r[2].alt], ['Kouign.jpg', 'At the bakery']);
  assert.ok(isSize('300') && isSize('300x200') && !isSize('At the bakery'));
});

test('a picture is found as Obsidian finds it: beside the sheet, from the top, by name nearest first', () => {
  const f = files(['Notes/Blog/_media/a.jpg', 'Notes/Blog/b.png', 'Notes/_media/c.png', 'Projects/P/G/_media/c.png', 'Notes/Blog/_media/Croissant (2).jpg']);
  const s = 'Notes/Blog/Post.md';
  assert.equal(resolveImage(s, '_media/a.jpg', false, f), 'Notes/Blog/_media/a.jpg');
  assert.equal(resolveImage(s, '_media/Croissant%20(2).jpg', false, f), 'Notes/Blog/_media/Croissant (2).jpg');
  assert.equal(resolveImage(s, 'b.png', false, f), 'Notes/Blog/b.png');
  assert.equal(resolveImage(s, 'Projects/P/G/_media/c.png', false, f), 'Projects/P/G/_media/c.png', 'a path from the top');
  assert.equal(resolveImage(s, '../_media/c.png', false, f), 'Notes/_media/c.png');
  assert.equal(resolveImage(s, 'https://example.com/x.png', false, f), null, 'on the web');
  assert.equal(resolveImage(s, '_media/gone.png', false, f), 'Notes/Blog/_media/gone.png', 'missing: where it would be');
  assert.equal(resolveImage(s, 'a.jpg', true, f), 'Notes/Blog/_media/a.jpg', '![[a.jpg]] beside it, in _media');
  assert.equal(resolveImage(s, 'c.png', true, f), 'Notes/_media/c.png', 'the nearer of two');
  assert.equal(resolveImage('Projects/P/G/x.md', 'c.png', true, f), 'Projects/P/G/_media/c.png');
  assert.equal(resolveImage(s, 'C.PNG', true, f), 'Notes/_media/c.png', 'a name in any case');
  assert.equal(resolveImage(s, 'G/_media/c.png', true, f), 'Projects/P/G/_media/c.png', 'the end of a path');
});

test('links written for a picture: beside, elsewhere, with spaces and parentheses', () => {
  assert.equal(relativeHref('Notes/Blog', 'Notes/Blog/_media/Croissant (2).jpg'), '_media/Croissant%20%282%29.jpg');
  assert.equal(relativeHref('Notes/Blog', 'Notes/Other/_media/x.png'), '../Other/_media/x.png');
  assert.equal(href('a b.jpg'), 'a%20b.jpg');
});

test('the markup reads ![[picture.png]] as a picture, its caption only when it is not a size', () => {
  const t = '![[Kouign.jpg|At the bakery]]';
  const [n] = parseInline(t, 0, t.length);
  assert.equal(n.type, 'image');
  assert.equal(n.data.url, 'Kouign.jpg');
  assert.equal(n.data.wiki, true);
  assert.equal(t.slice(n.inner[0], n.inner[1]), 'At the bakery');
  const s = '![[Kouign.jpg|300]]';
  const [m] = parseInline(s, 0, s.length);
  assert.equal(s.slice(m.inner[0], m.inner[1]), '', 'a size is no caption');
  const [L] = parseLines(s);
  assert.equal(L.type, 'image', 'a line of its own');
  assert.equal(plainLine(t, parseLines(t)[0], { images: true }), 'At the bakery');
  const note = '![[A Note]]';
  assert.notEqual(parseInline(note, 0, note.length).find((x) => x.type === 'image'), 'a note embedded is not a picture');
  assert.equal(parseInline(note, 0, note.length).some((x) => x.type === 'image'), false);
});

test('the Media list: a project’s pictures, folder by folder, and the sheets that show each', async () => {
  const { store } = await lib({
    'Projects/Pastry/Drafts/Croissants.md': '# Croissants\n![](_media/croissant.jpg)\nAnd ![[kouign.jpg]].\n',
    'Projects/Pastry/Drafts/Kouign.md': '# Kouign\n![[kouign.jpg|300]]\n',
    'Projects/Pastry/Drafts/_media/croissant.jpg': PNG,
    'Projects/Pastry/Drafts/_media/kouign.jpg': PNG,
    'Projects/Pastry/_media/unused.png': PNG,
    'Notes/_media/elsewhere.png': PNG,
  });
  const pics = store.pictures('Projects/Pastry');
  assert.deepEqual(pics.map((p) => [p.name, p.folder, p.uses.length]), [
    ['unused.png', 'Projects/Pastry', 0],
    ['croissant.jpg', 'Projects/Pastry/Drafts', 1],
    ['kouign.jpg', 'Projects/Pastry/Drafts', 2],
  ]);
  assert.equal(store.pictureCount('Projects/Pastry'), 3);
  assert.equal(store.projectNode('Projects/Pastry').pictureCount, 3);
  assert.equal(store.library().pictureCount, 1);
  assert.deepEqual(store.sheetList('Projects/Pastry#media'), { title: 'Media', media: 'Projects/Pastry', sections: [] });
});

test('a sheet moved to another group takes its pictures: moved when nothing else shows them, copied when something does', async () => {
  const { storage, store } = await lib({
    'Notes/Drafts/Croissants.md': '# Croissants\n![Flaky](_media/croissant.jpg)\n![[shared.jpg]]\n![](../Shared/_media/far.png)\n',
    'Notes/Drafts/Other.md': '# Other\n![](_media/shared.jpg)\n',
    'Notes/Drafts/_media/croissant.jpg': PNG,
    'Notes/Drafts/_media/shared.jpg': PNG,
    'Notes/Shared/_media/far.png': PNG,
    'Notes/Posted/_media/croissant.jpg': 'another picture of that name',
    'Notes/Posted/.moshe.json': '{}',
  });
  const [to] = store.moveSheets(['Notes/Drafts/Croissants.md'], 'Notes/Posted');
  await store.flush();
  const text = store.text(to);
  assert.match(text, /!\[Flaky\]\(_media\/croissant%202\.jpg\)/u, 'moved beside it, under a name not taken');
  assert.match(text, /!\[\[shared\.jpg\]\]/u, 'an embed by name stays as written');
  assert.match(text, /!\[\]\(\.\.\/Shared\/_media\/far\.png\)/u, 'a picture elsewhere stays, its link written from here');
  const got = (await storage.list()).files;
  assert.ok(got.includes('Notes/Posted/_media/croissant 2.jpg') && !got.includes('Notes/Drafts/_media/croissant.jpg'), 'moved: nothing else showed it');
  assert.ok(got.includes('Notes/Posted/_media/shared.jpg') && got.includes('Notes/Drafts/_media/shared.jpg'), 'copied: Other still shows it');
  assert.equal((await storage.read('Notes/Posted/_media/croissant 2.jpg')).text, PNG);
  assert.equal(store.resolveImage(to, 'shared.jpg', true), 'Notes/Posted/_media/shared.jpg', 'the embed finds the copy beside it');
  assert.equal(store.resolveImage('Notes/Drafts/Other.md', '_media/shared.jpg'), 'Notes/Drafts/_media/shared.jpg');
});

test('two sheets moved together that show one picture take it once', async () => {
  const { storage, store } = await lib({
    'Notes/A/one.md': '# One\n![](_media/p.jpg)\n',
    'Notes/A/two.md': '# Two\n![](_media/p.jpg)\n',
    'Notes/A/_media/p.jpg': PNG,
    'Notes/B/.moshe.json': '{}',
  });
  store.moveSheets(['Notes/A/one.md', 'Notes/A/two.md'], 'Notes/B');
  await store.flush();
  const got = (await storage.list()).files.filter((f) => f.endsWith('.jpg'));
  assert.deepEqual(got, ['Notes/B/_media/p.jpg']);
  assert.match(store.text('Notes/B/two.md'), /\(_media\/p\.jpg\)/u);
});

test('a picture from the Media list placed in a sheet in another folder', async () => {
  const { storage, store } = await lib({
    'Projects/P/G/Post.md': '# Post\n',
    'Projects/P/G/Used.md': '# Used\n![](../_media/kept.jpg)\n',
    'Projects/P/_media/new.jpg': PNG,
    'Projects/P/_media/kept.jpg': PNG,
  });
  assert.equal(store.placePicture('Projects/P/_media/new.jpg', 'Projects/P/G/Post.md'), '_media/new.jpg');
  assert.equal(store.placePicture('Projects/P/_media/kept.jpg', 'Projects/P/G/Post.md'), '_media/kept.jpg');
  await store.flush();
  const got = (await storage.list()).files.filter((f) => f.endsWith('.jpg')).sort();
  assert.deepEqual(got, ['Projects/P/G/_media/kept.jpg', 'Projects/P/G/_media/new.jpg', 'Projects/P/_media/kept.jpg'], 'the unused one moved, the used one copied');
  assert.equal(store.placePicture('Projects/P/G/_media/new.jpg', 'Projects/P/G/Post.md'), '_media/new.jpg', 'already beside it: nothing moves');
});

test('a picture renamed, and every sheet that shows it changed to say so', async () => {
  const { storage, store } = await lib({
    'Notes/A/one.md': '# One\n![Flaky](_media/IMG_2041.jpg)\n',
    'Notes/A/two.md': '# Two\n![[IMG_2041.jpg|300]]\n',
    'Notes/B/three.md': '# Three\n![](../A/_media/IMG_2041.jpg)\n',
    'Notes/A/_media/IMG_2041.jpg': PNG,
    'Notes/A/_media/taken.jpg': PNG,
  });
  assert.equal(store.renamePicture('Notes/A/_media/IMG_2041.jpg', 'taken'), null, 'a name taken');
  const to = store.renamePicture('Notes/A/_media/IMG_2041.jpg', 'Croissant (Tartine)');
  assert.equal(to, 'Notes/A/_media/Croissant (Tartine).jpg', 'the extension kept');
  await store.flush();
  assert.equal(store.text('Notes/A/one.md'), '# One\n![Flaky](_media/Croissant%20%28Tartine%29.jpg)\n');
  assert.equal(store.text('Notes/A/two.md'), '# Two\n![[Croissant (Tartine).jpg|300]]\n');
  assert.equal(store.text('Notes/B/three.md'), '# Three\n![](../A/_media/Croissant%20%28Tartine%29.jpg)\n');
  assert.ok((await storage.list()).files.includes('Notes/A/_media/Croissant (Tartine).jpg'));
  for (const s of ['Notes/A/one.md', 'Notes/A/two.md', 'Notes/B/three.md']) {
    const r = imageRefs(store.text(s))[0];
    assert.equal(store.resolveImage(s, r.url, r.wiki), to);
  }
});

test('a duplicated project has its own pictures', async () => {
  const { storage, store } = await lib({
    'Projects/P/.moshe.json': '{}',
    'Projects/P/G/Post.md': '# Post\n![](_media/p.jpg)\n',
    'Projects/P/G/_media/p.jpg': PNG,
    'Projects/P/G/_media/Hand.excalidraw.md': 'drawing',
  });
  const to = store.duplicateProject('Projects/P');
  await store.flush();
  const got = (await storage.list()).files;
  assert.ok(got.includes(`${to}/G/_media/p.jpg`) && got.includes(`${to}/G/_media/Hand.excalidraw.md`));
  assert.equal((await storage.read(`${to}/G/_media/p.jpg`)).text, PNG);
});

test('a picture deleted, and a new one’s name', async () => {
  const { storage, store } = await lib({ 'Notes/A/one.md': '# One\n', 'Notes/A/_media/x.jpg': PNG });
  assert.equal(store.newPicturePath('Notes/A/one.md', 'x.jpg'), 'Notes/A/_media/x 2.jpg');
  assert.equal(store.newPicturePath('Notes/A/one.md', 'a: b?.jpg'), 'Notes/A/_media/a b.jpg');
  store.removePicture('Notes/A/_media/x.jpg');
  await store.flush();
  assert.ok(!(await storage.list()).files.includes('Notes/A/_media/x.jpg'));
  store.noteFile('Notes/A/_media/y.jpg');
  assert.equal(store.pictureCount('Notes'), 1);
});
