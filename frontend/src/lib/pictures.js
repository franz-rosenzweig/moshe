// Pictures: added from a file (pasted, dropped, picked or taken with the
// phone's camera), saved beside the sheet in _media (engine/src/media.js), and
// what the Media list and the picture viewer do with one.
import { app, store, toast, theStorage, openSheet, revealSheet } from './state.svelte.js';
import { ui, confirm, openDialog } from './ui.svelte.js';

const PICTURE_FILE = /\.(?:png|jpe?g|gif|webp|svg|heic|heif|avif|bmp|tiff?)$/iu;
/** Is this file a picture? (Some pickers leave the type empty: the name says.) */
export const isPictureFile = (f) => !!f && (/^image\//u.test(f.type || '') || PICTURE_FILE.test(f.name || ''));

/** Can this library keep pictures? (Not the demo's, in the browser.) */
export function canKeepPictures() {
  const s = theStorage();
  return !!(s && s.writeRaw && s.rawUrl);
}

/** A picture's address for an <img>. */
export function pictureUrl(path) {
  const s = theStorage();
  return s && s.rawUrl ? s.rawUrl(path) : '';
}

const two = (n) => String(n).padStart(2, '0');

/** The name a picture is saved under: its own, unless that says nothing (a pasted
 *  "image.png", or the number Android's photo picker gives it), when it is
 *  "Photo 2026-12-09 10.15.jpg", from when it was taken. */
function nameFor(f) {
  const m = /\.([^.]+)$/u.exec(f.name || '');
  const ext = (m ? m[1] : (f.type || 'image/png').split('/')[1] || 'png').toLowerCase().replace('jpeg', 'jpg').replace(/\+.*$/u, '');
  const stem = (f.name || '').replace(/\.[^.]+$/u, '').trim();
  if (stem && !/^(?:image|\d+|image[:_-]?\d+)$/iu.test(stem)) return `${stem}.${ext}`;
  const d = new Date(f.lastModified || Date.now());
  const kind = /^(?:png|gif)$/u.test(ext) ? 'Image' : 'Photo';
  return `${kind} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${ext}`;
}

/** A picture every device can show: an iPhone's HEIC (or a TIFF, a BMP) made a JPEG,
 *  when this browser can read it; anything else as it is. */
async function webFriendly(f) {
  if (!/heic|heif|tiff?|bmp/iu.test(`${f.type} ${f.name}`)) return f;
  try {
    const bmp = await createImageBitmap(f);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    if (blob) return new File([blob], (f.name || 'Photo').replace(/\.[^.]+$/u, '') + '.jpg', { type: 'image/jpeg', lastModified: f.lastModified });
  } catch { /* kept as it is */ }
  return f;
}

/**
 * Pictures saved into a folder's _media: beside a sheet (`sheet`), or into a
 * project's or Notes' own (`dir`) from the Media list. → their paths
 */
export async function savePictures(files, { sheet = null, dir = null } = {}) {
  const s = theStorage();
  if (!canKeepPictures()) { toast('Pictures can’t be kept here'); return []; }
  const out = [];
  for (const f0 of files) {
    const f = await webFriendly(f0);
    const path = sheet ? store.newPicturePath(sheet, nameFor(f)) : store.newPicturePath(dir, nameFor(f), true);
    try {
      await s.writeRaw(path, f);
      store.noteFile(path);
      out.push(path);
    } catch (err) { toast(`Could not add the picture: ${err.message}`); }
  }
  return out;
}

/** The system's picker (on a phone, the gallery or the camera), for pictures. Opened at
 *  once, inside the tap that asked for it, as browsers require. → the files chosen */
export function pickPictureFiles() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.onchange = () => resolve([...(input.files || [])].filter(isPictureFile));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/** Into a project's (or Notes') Media, from the picker. */
export async function addToMedia(scope, files = null) {
  const list = files || (await pickPictureFiles());
  if (!list.length) return [];
  const got = await savePictures(list, { dir: scope });
  if (got.length) toast(got.length === 1 ? 'Added 1 picture' : `Added ${got.length} pictures`);
  return got;
}

/** A sheet opened at a place in it (where it shows a picture). */
export function showInSheet(sheet, at) {
  ui.photo = null;
  app.pendingJump = { path: sheet, at };
  revealSheet(sheet);
  openSheet(sheet);
  app.phone = 'editor';
}

/** The picture into the sheet being written, at the cursor (brought beside it first). */
export function insertInSheet(path) {
  if (!app.sheet) return;
  ui.photo = null;
  app.phone = 'editor';
  window.mosheCommand('insertPicture', path);
}

/** A new name for a picture; every sheet that shows it is changed to say so. → its new path */
export async function renamePicture(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const want = await openDialog('name', { title: 'Rename Picture', value: name, ok: 'Rename' });
  if (!want || want === name) return path;
  const to = store.renamePicture(path, want);
  if (!to) { toast('That name is taken'); return path; }
  if (ui.photo && ui.photo.path === path) ui.photo = { ...ui.photo, path: to, list: (ui.photo.list || []).map((p) => (p === path ? to : p)) };
  return to;
}

/** The picture deleted, after asking (and saying which sheets show it). */
export async function deletePicture(path, uses = []) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const where = uses.length === 1 ? `“${store.sheetInfo(uses[0].sheet).title}” shows it.` : uses.length ? `${uses.length} sheets show it.` : '';
  if (!(await confirm(`Delete “${name}”?`, where, 'Delete', true))) return false;
  store.removePicture(path);
  if (ui.photo && ui.photo.path === path) {
    const list = (ui.photo.list || []).filter((p) => p !== path);
    ui.photo = list.length ? { path: list[0], list } : null;
  }
  return true;
}

/** What can be done with a picture, as a menu: insert it, the sheets that show it, rename, delete. */
export function pictureMenu(path, uses) {
  const here = app.sheet ? store.sheetInfo(app.sheet) : null;
  return [
    here ? { label: `Insert in “${here.title || 'Untitled'}”`, icon: 'image', action: () => insertInSheet(path) } : null,
    ...uses.map((u) => ({ label: `Show in “${store.sheetInfo(u.sheet).title || 'Untitled'}”`, icon: 'file-text', action: () => showInSheet(u.sheet, u.at) })),
    { sep: true },
    { label: 'Rename…', action: () => renamePicture(path) },
    { label: 'Delete…', icon: 'trash-2', action: () => deletePicture(path, uses) },
  ];
}
