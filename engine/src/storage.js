// Where the files are. The engine's store works on its own copy of the vault
// in memory and speaks to storage only to load it, to write what changed, and
// to notice what someone else changed. Every storage is this interface, and
// every call is asynchronous, because the Mac's and Android's bridges are.
//
//   list()            every file under the root, as POSIX paths, and every
//                     directory: { files: string[], dirs: string[] }. It may
//                     leave out what is inside IGNORED_DIRS other than .moshe
//                     (.git, .obsidian…): nothing reads there.
//   read(path)        { text, mtime } or null if there is no such file
//   readMany(paths)   optional: [read(p) for each p], in one go — a folder
//                     scan is then one round trip over a bridge, not hundreds
//   write(path, text) atomically, making parent directories → { mtime }
//   remove(path)      a file; nothing if it is not there
//   move(from, to)    a file or a whole directory, making parents. Refuses
//                     (throws) if a file or a non-empty directory is at `to`,
//                     and loses nothing; a directory may replace an empty one,
//                     as rename(2) does (the store relies on that)
//   removeDir(path)   a directory, only if it is empty: true if there is none
//                     there afterwards, false if it had something in it
//   mkdir(path)       a directory and its parents; nothing if it is there
//   copy(from, to)    a file as it is, bytes and all (a picture), making
//                     parents; refuses (throws) if something is at `to`
//
// and, where a storage can keep pictures (every one but IndexedDB's):
//
//   readBytes(path, max?)   a file as it is: a Uint8Array, or null if there is
//                           no such file; EFBIG if it is larger than `max`
//   writeRaw(path, blob)    a file as these bytes, atomically → { mtime }
//
// A path is relative to the root, '/'-separated, with no '', '.' or '..'
// segment; anything else is refused (checkPath). Text is exactly what was
// written: no newline translation, no byte-order mark, no normalisation.
// mtime is a number that changes when the file does; nothing else reads it.
// docs/BRIDGE.md is this contract as the native shells implement it, and
// storage-conformance.js checks any storage against it.

/** Directories the store never reads inside (store.js has the same list). */
export const IGNORED_DIRS = new Set(['.moshe', '.obsidian', '.trash', '.git', '.stfolder', '.stversions', 'node_modules']);

export class StorageError extends Error {
  /** @param {string} code  ENOENT, EEXIST, EINVAL, EACCES, ENOSPC, EIO… */
  constructor(code, message) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

/** A path storage will take, or a StorageError. */
export function checkPath(path) {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\') || path.includes('\0')
      || path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new StorageError('EINVAL', `not a path inside the vault: ${JSON.stringify(path)}`);
  }
  return path;
}

/** A file's bytes from where the page loads it (a storage's rawUrl): null if
 *  it is not there, EFBIG past `max` bytes, read no further than that. */
export async function fetchBytes(url, max = Infinity, fetchFn = globalThis.fetch.bind(globalThis)) {
  let r;
  try {
    r = await fetchFn(url, { cache: 'no-store', credentials: 'same-origin' });
  } catch (e) {
    throw new StorageError('EIO', `${url}: ${e && e.message ? e.message : e}`);
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new StorageError(r.status === 401 || r.status === 403 ? 'EACCES' : 'EIO', `${url}: HTTP ${r.status}`);
  const tooBig = () => new StorageError('EFBIG', `${url}: larger than ${max} bytes`);
  if (Number(r.headers.get('content-length')) > max) {
    if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
    throw tooBig();
  }
  if (!r.body || !r.body.getReader) {
    const all = new Uint8Array(await r.arrayBuffer());
    if (all.length > max) throw tooBig();
    return all;
  }
  const reader = r.body.getReader(), parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { reader.cancel().catch(() => {}); throw tooBig(); }
    parts.push(value);
  }
  return joinBytes(parts, size);
}

function joinBytes(parts, size) {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** What writeRaw was given (a Blob, or bytes) as a Uint8Array. */
export async function bytesOf(blob) {
  if (blob instanceof Uint8Array) return blob;
  if (blob instanceof ArrayBuffer) return new Uint8Array(blob);
  return new Uint8Array(await blob.arrayBuffer());
}

/** readMany for a storage that has only read. */
export async function readEach(storage, paths) {
  if (typeof storage.readMany === 'function') return storage.readMany(paths);
  const out = [];
  for (const p of paths) out.push(await storage.read(p));
  return out;
}

/** A vault in memory: for tests, and for the browser before it has a folder. */
export class MemoryStorage {
  constructor(files = {}) {
    this.files = new Map(Object.entries(files).map(([p, text]) => [p, { text, mtime: 1 }]));
    this.dirs = new Set();
    for (const p of this.files.keys()) this._parents(p);
    this.clock = 1;
  }

  _parents(path) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) this.dirs.add(parts.slice(0, i).join('/'));
  }

  async list() {
    return { files: [...this.files.keys()], dirs: [...this.dirs] };
  }

  async read(path) {
    const f = this.files.get(checkPath(path));
    return f ? { text: f.text, mtime: f.mtime } : null;
  }

  async readMany(paths) {
    return Promise.all(paths.map((p) => this.read(p)));
  }

  async write(path, text) {
    this._parents(checkPath(path));
    const mtime = ++this.clock;
    this.files.set(path, { text, mtime });
    return { mtime };
  }

  /** A file as bytes (a picture): kept as they are, and as text for read(). */
  async writeRaw(path, blob) {
    this._parents(checkPath(path));
    const bytes = (await bytesOf(blob)).slice();
    const mtime = ++this.clock;
    this.files.set(path, { text: new TextDecoder().decode(bytes), bytes, mtime });
    return { mtime };
  }

  async readBytes(path, max = Infinity) {
    const f = this.files.get(checkPath(path));
    if (!f) return null;
    const bytes = f.bytes || new TextEncoder().encode(f.text);
    if (bytes.length > max) throw new StorageError('EFBIG', `${path}: larger than ${max} bytes`);
    return bytes.slice();
  }

  async remove(path) {
    this.files.delete(checkPath(path));
  }

  async move(from, to) {
    checkPath(from); checkPath(to);
    if (!this.files.has(from) && !this.dirs.has(from)) throw new StorageError('ENOENT', `not there: ${from}`);
    const toPrefix = to + '/';
    const emptyDir = this.dirs.has(to) && ![...this.files.keys()].some((p) => p.startsWith(toPrefix))
      && ![...this.dirs].some((d) => d.startsWith(toPrefix));
    if (this.files.has(to) || (this.dirs.has(to) && !(emptyDir && this.dirs.has(from)))) {
      throw new StorageError('EEXIST', `already there: ${to}`);
    }
    if (emptyDir) this.dirs.delete(to);          // rename(2): an empty folder in the way is replaced
    if (this.files.has(from)) {
      this._parents(to);
      this.files.set(to, this.files.get(from));
      this.files.delete(from);
      return;
    }
    const prefix = from + '/';
    for (const [p, f] of [...this.files]) {
      if (p.startsWith(prefix)) {
        this.files.delete(p);
        const q = to + '/' + p.slice(prefix.length);
        this._parents(q);
        this.files.set(q, f);
      }
    }
    for (const d of [...this.dirs]) {
      if (d === from || d.startsWith(prefix)) {
        this.dirs.delete(d);
        this.dirs.add(to + d.slice(from.length));
      }
    }
    this._parents(to + '/x');
  }

  async mkdir(path) {
    this._parents(checkPath(path) + '/x');
  }

  /** A file copied as it is (a picture). Refuses if something is at `to`. */
  async copy(from, to) {
    checkPath(from); checkPath(to);
    const f = this.files.get(from);
    if (!f) throw new StorageError('ENOENT', `not there: ${from}`);
    if (this.files.has(to) || this.dirs.has(to)) throw new StorageError('EEXIST', `already there: ${to}`);
    this._parents(to);
    this.files.set(to, { ...f, mtime: ++this.clock });
  }

  /** True when there is no directory there afterwards, false when it was not empty. */
  async removeDir(path) {
    const prefix = checkPath(path) + '/';
    if ([...this.files.keys()].some((p) => p.startsWith(prefix))) return false;
    if ([...this.dirs].some((d) => d.startsWith(prefix))) return false;
    this.dirs.delete(path);
    return true;
  }

  /** Every file's text, for tests: { path: text }. */
  snapshot() {
    return Object.fromEntries([...this.files].map(([p, f]) => [p, f.text]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }
}
