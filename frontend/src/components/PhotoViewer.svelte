<script>
  // A picture shown whole, over everything (ui.photo): from the Media list, or
  // its preview in the text double-clicked. Its name, the sheets that show it,
  // and what can be done with it; the arrows (or a swipe) to the next one.
  import Icon from './Icon.svelte';
  import { app, store } from '../lib/state.svelte.js';
  import { ui } from '../lib/ui.svelte.js';
  import { pictureUrl, insertInSheet, showInSheet, renamePicture, deletePicture } from '../lib/pictures.js';

  const ph = $derived(ui.photo);
  const info = $derived.by(() => { app.version; return ph && store && store.exists(ph.path) ? store.picture(ph.path) : null; });
  const list = $derived(ph && ph.list && ph.list.length ? ph.list : ph ? [ph.path] : []);
  const at = $derived(ph ? list.indexOf(ph.path) : -1);
  const here = $derived.by(() => { app.version; return app.sheet && store && store.exists(app.sheet) ? store.sheetInfo(app.sheet) : null; });

  const close = () => { ui.photo = null; };
  function step(d) {
    if (!ph || list.length < 2) return;
    const i = (at + d + list.length) % list.length;
    ui.photo = { ...ph, path: list[i] };
  }
  // gone (deleted, or renamed elsewhere): closed
  $effect(() => { if (ph && store && !info) close(); });

  function key(e) {
    if (!ph || ui.dialog || ui.menu) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  let x0 = null;
  const down = (e) => { x0 = e.clientX; };
  const up = (e) => { if (x0 !== null && Math.abs(e.clientX - x0) > 60) step(e.clientX < x0 ? 1 : -1); x0 = null; };
</script>

<svelte:window onkeydowncapture={key} />

{#if ph && info}
  <div class="viewer" role="dialog" aria-modal="true" aria-label={info.name}>
    <div class="top">
      <span class="name" title={ph.path}>{info.name}</span>
      {#if list.length > 1}<span class="count">{at + 1} / {list.length}</span>{/if}
      <span class="grow"></span>
      {#if here}<button class="act" title={`Insert in “${here.title || 'Untitled'}”`} onclick={() => insertInSheet(ph.path)}><Icon name="image" size={16} /> <span>Insert</span></button>{/if}
      <button class="icon" title="Rename…" onclick={() => renamePicture(ph.path)}><Icon name="pencil" size={17} /></button>
      <button class="icon" title="Delete…" onclick={() => deletePicture(ph.path, info.uses)}><Icon name="trash-2" size={17} /></button>
      <button class="icon" title="Close" onclick={close}><Icon name="x" size={19} /></button>
    </div>
    <div class="stage" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) close(); }} onpointerdown={down} onpointerup={up}>
      {#if list.length > 1}<button class="nav prev" title="Previous" onclick={() => step(-1)}><Icon name="chevron-left" size={26} stroke={2} /></button>{/if}
      {#key ph.path}<img src={pictureUrl(ph.path)} alt={info.name} draggable="false" />{/key}
      {#if list.length > 1}<button class="nav next" title="Next" onclick={() => step(1)}><Icon name="chevron-right" size={26} stroke={2} /></button>{/if}
    </div>
    <div class="uses">
      {#each info.uses as u (u.sheet)}
        <button class="chip" onclick={() => showInSheet(u.sheet, u.at)}><Icon name="file-text" size={13} /> {store.sheetInfo(u.sheet).title || 'Untitled'}</button>
      {:else}
        <span class="none">Not used</span>
      {/each}
    </div>
  </div>
{/if}

<style>
  .viewer { position: fixed; inset: 0; z-index: 55; background: #111113; color: #f2f2f2; display: flex; flex-direction: column; }
  .top { display: flex; align-items: center; gap: 10px; padding: 10px 12px 10px 18px; padding-top: max(10px, env(safe-area-inset-top)); flex: none; }
  /* clear of the Mac's traffic lights, but in full screen */
  :global(html.moshe-mac:not(.moshe-fullscreen)) .top { padding-left: 90px; min-height: 56px; }
  .name { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .count { font-size: 12px; color: rgba(255, 255, 255, 0.55); flex: none; }
  .grow { flex: 1; }
  .top button { border: 0; background: none; color: inherit; display: flex; align-items: center; gap: 6px; border-radius: 7px; flex: none; }
  .icon { padding: 6px; }
  .act { padding: 6px 12px; background: rgba(255, 255, 255, 0.14) !important; font-size: 13px; }
  .top button:hover { background: rgba(255, 255, 255, 0.12); }
  .stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; position: relative; padding: 0 56px; touch-action: pan-y; }
  .stage img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px; user-select: none; -webkit-user-select: none; }
  .nav { position: absolute; top: 50%; transform: translateY(-50%); border: 0; background: rgba(255, 255, 255, 0.1); color: #fff; width: 40px; height: 40px; border-radius: 50%; display: flex; align-items: center; justify-content: center; }
  .nav:hover { background: rgba(255, 255, 255, 0.2); }
  .prev { left: 10px; }
  .next { right: 10px; }
  .uses { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; padding: 12px 16px 16px; padding-bottom: max(16px, env(safe-area-inset-bottom)); flex: none; }
  .chip { border: 0; background: rgba(255, 255, 255, 0.12); color: inherit; font-size: 13px; padding: 6px 12px; border-radius: 16px; display: flex; align-items: center; gap: 6px; max-width: 100%; }
  .chip:hover { background: rgba(255, 255, 255, 0.2); }
  .none { font-size: 13px; color: rgba(255, 255, 255, 0.55); font-style: italic; }
  @media (max-width: 600px) {
    .stage { padding: 0 8px; }
    .nav { display: none; }
  }
</style>
