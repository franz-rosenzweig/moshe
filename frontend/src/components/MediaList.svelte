<script>
  // A project's pictures (or the Notes section's), in the middle pane: every
  // one, under the group it's beside, with the sheet that shows it. Tapped,
  // it opens whole (PhotoViewer); dragged into the text, it's shown there.
  import Icon from './Icon.svelte';
  import { app, store } from '../lib/state.svelte.js';
  import { ui, openMenu } from '../lib/ui.svelte.js';
  import { addToMedia, canKeepPictures, isPictureFile, pictureMenu, pictureUrl } from '../lib/pictures.js';

  let { scope } = $props();
  let fileOver = $state(false);

  const pics = $derived.by(() => { app.version; return store ? store.pictures(scope) : []; });
  const paths = $derived(pics.map((p) => p.path));
  // the folder a picture is beside, by its name in the library
  function folderName(f) {
    if (f === scope) return scope === 'Notes' ? 'Inbox' : f.slice(f.lastIndexOf('/') + 1);
    return f.slice(f.lastIndexOf('/') + 1);
  }
  const sections = $derived.by(() => {
    const out = [];
    for (const p of pics) {
      const last = out[out.length - 1];
      if (last && last.folder === p.folder) last.items.push(p);
      else out.push({ folder: p.folder, name: folderName(p.folder), items: [p] });
    }
    return out;
  });
  const usedBy = (p) => (p.uses.length === 0 ? 'Not used' : p.uses.length === 1 ? store.sheetInfo(p.uses[0].sheet).title || 'Untitled' : `${p.uses.length} sheets`);

  function dragStart(e, p) {
    ui.drag = { kind: 'media', paths: [p.path] };
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', `![](${encodeURI(p.name)})`);
  }
  const files = (e) => [...((e.dataTransfer && e.dataTransfer.files) || [])].filter(isPictureFile);
</script>

<section class="media" class:file-over={fileOver} aria-label="Media"
  ondragover={(e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; fileOver = true; } }}
  ondragleave={(e) => { if (e.currentTarget === e.target) fileOver = false; }}
  ondrop={(e) => { fileOver = false; const f = files(e); if (f.length) { e.preventDefault(); addToMedia(scope, f); } }}>
  <header>
    <h2>Media</h2>
    {#if canKeepPictures()}<button class="add" title="Add Pictures…" onclick={() => addToMedia(scope)}><Icon name="plus" size={15} /></button>{/if}
  </header>
  <div class="scroll body">
    {#if !pics.length}
      <div class="empty">No Pictures</div>
    {/if}
    {#each sections as sec (sec.folder)}
      <div class="subhead">{sec.name}</div>
      <div class="grid">
        {#each sec.items as p (p.path)}
          <button class="tile" class:unused={!p.uses.length} draggable="true" title={p.name}
            ondragstart={(e) => dragStart(e, p)} ondragend={() => { if (ui.drag && ui.drag.kind === 'media') ui.drag = null; }}
            onclick={() => { ui.photo = { path: p.path, list: paths }; }}
            oncontextmenu={(e) => openMenu(e, pictureMenu(p.path, p.uses))}>
            <span class="thumb"><img src={pictureUrl(p.path)} alt="" loading="lazy" decoding="async" draggable="false"
              onerror={(e) => e.currentTarget.parentElement.classList.add('broken')} /></span>
            <span class="nm">{p.name}</span>
            <span class="use">{usedBy(p)}</span>
          </button>
        {/each}
      </div>
    {/each}
  </div>
</section>

<style>
  .media { background: var(--list-bg); height: 100%; display: flex; flex-direction: column; min-height: 0; }
  .media.file-over { box-shadow: inset 0 0 0 3px var(--accent); }
  header { display: flex; align-items: center; gap: 8px; padding: 0 12px 0 16px; height: 43px; border-bottom: 1px solid var(--sep-strong); flex: none; }
  h2 { margin: 0; font-size: 17px; font-weight: 700; color: var(--group-title); flex: 1; letter-spacing: -0.01em; }
  .add { border: 0; background: none; color: var(--icon); padding: 4px; border-radius: 5px; display: flex; }
  .add:hover { background: var(--hint-bg); }
  .body { flex: 1; min-height: 0; padding: 4px 12px 40px; }
  .subhead { font-size: 11px; font-weight: 700; color: var(--section); text-transform: uppercase; letter-spacing: 0.04em; padding: 14px 4px 6px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 10px; }
  .tile { border: 0; background: none; padding: 0; display: flex; flex-direction: column; align-items: stretch; text-align: left; color: var(--list-text); min-width: 0; cursor: default; border-radius: 8px; }
  .tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .thumb { display: block; aspect-ratio: 1; border-radius: 7px; overflow: hidden; background: var(--hint-bg); border: 1px solid var(--sep); }
  .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .thumb:global(.broken) img { visibility: hidden; }
  .nm { font-size: 12px; margin-top: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .use { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tile.unused .use { font-style: italic; }
  .empty { color: var(--muted); font-size: 15px; text-align: center; margin-top: 38vh; }
</style>
