// Pictures in sheets: what a sheet's ![](…) and ![[…]] point at, found the
// way Obsidian finds them, and the links Moshe writes for them. Pure functions
// over paths; the store (store.js) keeps the files and the texts.
//
// A picture lives beside the sheets that show it, in a folder called _media
// (docs/FORMAT.md), and Moshe writes ![](_media/name.jpg), relative to the
// sheet. Obsidian writes ![[name.jpg]] by default, and finds the file by its
// name anywhere in the vault, the nearest first; Moshe reads both.

export const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|svg|heic|heif|avif|bmp|tiff?)$/iu;
export const isImageName = (p) => IMAGE_EXT.test(p);
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;      // https:, data:, blob:, file:…
const IGNORED = /(?:^|\/)(?:\.moshe|\.obsidian|\.trash|\.git|\.stfolder|\.stversions|node_modules)(?:\/|$)/u;

/** Is this a picture in the library a sheet can show (not one in the trash, .git…)? */
export const isPicture = (p) => isImageName(p) && !IGNORED.test(p);

// ![alt](url "title"), the url maybe in <…> or with (balanced) parentheses in it;
// and ![[name.png]], ![[name.png|caption]], ![[name.png|300]]
const MD = /!\[((?:[^\]\n\\]|\\.)*)\]\(\s*(<[^>\n]*>|(?:[^()\s]|\([^()\s]*\))+)(\s+"[^"\n]*")?\s*\)/gu;
const WIKI = /!\[\[([^\]|\n]+?)(?:\|([^\]\n]*))?\]\]/gu;

/** Is an embed's text after | a size (Obsidian's ![[a.png|300]]) rather than a caption? */
export const isSize = (s) => /^\s*\d+(?:\s*x\s*\d+)?\s*$/u.test(s || '');

/**
 * The pictures a text shows, in order.
 * @returns {{from: number, to: number, url: string, urlFrom: number, urlTo: number, alt: string, title: string, wiki: boolean}[]}
 *   from/to the whole tag; urlFrom/urlTo the address in it (the name, for ![[…]])
 */
export function imageRefs(text) {
  const out = [];
  for (const m of text.matchAll(MD)) {
    const raw = m[2], angle = raw.startsWith('<');
    const urlFrom = m.index + m[0].indexOf(raw, 2 + m[1].length) + (angle ? 1 : 0);
    const url = angle ? raw.slice(1, -1) : raw;
    out.push({ from: m.index, to: m.index + m[0].length, url, urlFrom, urlTo: urlFrom + url.length, alt: m[1], title: m[3] ? m[3].trim().slice(1, -1) : '', wiki: false });
  }
  for (const m of text.matchAll(WIKI)) {
    const name = m[1].trim();
    if (!isImageName(name)) continue;
    const urlFrom = m.index + 3 + m[1].indexOf(name);
    out.push({ from: m.index, to: m.index + m[0].length, url: name, urlFrom, urlTo: urlFrom + name.length, alt: m[2] !== undefined && !isSize(m[2]) ? m[2] : '', title: '', wiki: true });
  }
  return out.sort((a, b) => a.from - b.from);
}

const dirOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);

/** `url` from the folder `dir`, '..' and '.' worked out; null if it climbs out of the library. */
export function joinRelative(dir, url) {
  const parts = dir ? dir.split('/') : [];
  for (const seg of url.split('/')) {
    if (seg === '..') { if (!parts.length) return null; parts.pop(); } else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function decoded(url) {
  try { return decodeURI(url); } catch { return url; }
}

/** How many folders two paths' folders share, from the top. */
function shared(a, b) {
  const x = a ? a.split('/') : [], y = b ? b.split('/') : [];
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

/**
 * The library path of a picture a sheet shows, or null for one on the web
 * (or nowhere a sheet could reach).
 * @param {string} sheet  the sheet's path
 * @param {string} url    what the tag says: ![](url) or ![[url]]
 * @param {boolean} wiki  an ![[…]] embed
 * @param {{has: (p: string) => boolean, named: (lowerName: string) => string[]}} files
 *   the library's files, and those of a name (lower-cased)
 * @returns {string|null}  a file there, or (for a ![](…) whose file is not there) where it would be
 */
export function resolveImage(sheet, url, wiki, files) {
  if (!url || EXTERNAL.test(url)) return null;
  const dir = dirOf(sheet);
  const u = wiki ? url.trim() : decoded(url.trim());
  const tail = u.replace(/^\/+/u, '');
  if (!wiki) {
    // beside the sheet, as Moshe writes it; then from the library's top
    // (Obsidian's "absolute path in vault"); then by name, nearest first
    const rel = u.startsWith('/') ? null : joinRelative(dir, u);
    if (rel && files.has(rel)) return rel;
    if (files.has(tail)) return tail;
    return nearest(dir, tail, files) || rel || tail;
  }
  for (const c of [joinRelative(dir, `_media/${tail}`), joinRelative(dir, tail), tail]) if (c && files.has(c)) return c;
  return nearest(dir, tail, files);
}

/** The file whose path ends with `tail` that is nearest the folder `dir`. */
function nearest(dir, tail, files) {
  const t = tail.toLowerCase();
  const hits = files.named(baseOf(t)).filter((f) => { const l = f.toLowerCase(); return l === t || l.endsWith(`/${t}`); });
  if (!hits.length) return null;
  hits.sort((a, b) => shared(dirOf(b), dir) - shared(dirOf(a), dir) || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  return hits[0];
}

/** Every picture tag in a text given to `fn`, which returns the tag to put in its place (or null to keep it). */
export function rewriteImages(text, fn) {
  let out = '', last = 0;
  for (const r of imageRefs(text)) {
    const s = fn(r);
    if (s === null || s === undefined) continue;
    out += text.slice(last, r.from) + s;
    last = r.to;
  }
  return out + text.slice(last);
}

/** A library path as a link from the library's top writes it. */
export const pathHref = (path) => path.split('/').map((s) => href(s)).join('/');

/** A file name as a link writes it: spaces and the like escaped, and parentheses too
 *  (a "Photo (2).jpg" would end the ![](…) early). */
export const href = (name) => encodeURI(name).replace(/\(/gu, '%28').replace(/\)/gu, '%29');

/** The link from a sheet in `dir` to a picture at `path`: _media/name.jpg beside it,
 *  ../Other/_media/name.jpg elsewhere. */
export function relativeHref(dir, path) {
  const from = dir ? dir.split('/') : [], to = path.split('/');
  let n = 0;
  while (n < from.length && n < to.length - 1 && from[n] === to[n]) n++;
  return [...from.slice(n).map(() => '..'), ...to.slice(n)].map(href).join('/');
}

/** A picture's file name, made safe for every disk and for a link: no slashes, colons,
 *  #, ^, [ ] or |, which Obsidian refuses in a name. */
export function safeName(name) {
  return name.replace(/[\\/:*?"<>|#^[\]]/gu, ' ').replace(/\s+/gu, ' ').replace(/ (\.[^.]+)$/u, '$1').trim();
}
