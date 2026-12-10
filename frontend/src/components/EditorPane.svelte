<script>
  // The editor pane: the open sheet; or, when several are selected or glued
  // together, all of them one after another, each its own sheet; and a
  // second editor beside it on request (translation mode puts a sheet's
  // counterpart there, paragraph beside paragraph).
  import { untrack } from 'svelte';
  import Editor from './Editor.svelte';
  import Counter from './Counter.svelte';
  import InkPage from './InkPage.svelte';
  import Icon from './Icon.svelte';
  import { app, store, openSheet, persist } from '../lib/state.svelte.js';
  import { ui, menuUnder } from '../lib/ui.svelte.js';
  import { translationPair } from '../lib/translation.js';

  let first = $state(null);
  let views = new Map();
  const register = (p, v) => { if (v) views.set(p, v); else views.delete(p); };

  const sheets = $derived.by(() => {
    app.version;
    if (!store || !app.sheet || !store.exists(app.sheet)) return [];
    const flat = store.sheetList(app.selection).sections.flatMap((s) => s.sheets.map((x) => x.path));
    if (app.selected.length > 1) return flat.filter((p) => app.selected.includes(p)).slice(0, 50);
    const run = store.gluedRun(app.sheet);
    return run.length > 1 ? run : [app.sheet];
  });
  // a handwritten sheet (front matter "ink"): its page, and its text beside it when it's being typed up
  const ink = $derived.by(() => {
    app.version;
    if (sheets.length !== 1) return null;
    const rel = store.sheetInfo(sheets[0]).ink;
    if (!rel) return null;
    const dir = sheets[0].slice(0, sheets[0].lastIndexOf('/'));
    const drawing = `${dir}/${rel}`.replace(/\/\.\//gu, '/');
    return { sheet: sheets[0], drawing, picture: drawing.replace(/\.excalidraw\.md$/u, '.svg') };
  });
  const second = $derived.by(() => { app.version; return app.second && store && store.exists(app.second) ? app.second : null; });
  const pair = $derived.by(() => { app.version; return app.translation && app.sheet ? translationPair(store, app.sheet) : null; });
  const other = $derived(pair ? pair.other : second);
  const isOutline = $derived.by(() => { app.version; const p = second && store.projectOf(second); return !!(p && store.outlineOf(p) === second); });
  // each editor's name in its strip when split: the sheet's title, or the side of a translation, or the outline
  const titleOf = (p) => (p && store.exists(p) ? store.sheetInfo(p).title || 'Untitled' : '');
  const firstName = $derived.by(() => { app.version; return pair ? (pair.side === 'original' ? 'Original' : 'Translation') : sheets.length > 1 ? `${sheets.length} Sheets` : titleOf(sheets[0]); });
  const secondName = $derived.by(() => { app.version; return pair ? (pair.side === 'original' ? 'Translation' : 'Original') : isOutline ? 'Outline' : titleOf(second); });

  // the split's divider: dragged, the first editor's share of the pane (app.split, kept); double-clicked, even
  let paneEl = $state(null);
  const MIN_SIDE = 260;
  const share = $derived(Math.min(0.85, Math.max(0.15, app.split || 0.5)));
  function dragDivider(e) {
    if (e.button !== 0 || !paneEl) return;
    e.preventDefault();
    const handle = e.currentTarget, vertical = app.splitVertical;
    handle.setPointerCapture(e.pointerId);
    const root = document.documentElement, cls = vertical ? 'resizing-rows' : 'resizing';
    root.classList.add(cls);
    const move = (ev) => {
      const r = paneEl.getBoundingClientRect(), size = vertical ? r.height : r.width;
      const least = Math.min(vertical ? 140 : MIN_SIDE, size / 2) / size;
      const at = ((vertical ? ev.clientY - r.top : ev.clientX - r.left)) / size;
      app.split = Math.round(Math.min(1 - least, Math.max(least, at)) * 1000) / 1000;
    };
    const done = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', done);
      handle.removeEventListener('pointercancel', done);
      root.classList.remove(cls);
      persist();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', done);
    handle.addEventListener('pointercancel', done);
  }

  // a sheet dragged from the list onto the pane: over the first editor it opens there, over the second
  // (or, not split, the right half, the lower when arranged top/bottom) it opens beside
  let dropZone = $state(null);
  const draggingSheets = (e) => !!(ui.drag && ui.drag.kind === 'sheets' && !(e.dataTransfer && [...e.dataTransfer.types].includes('Files')));
  function zoneAt(e) {
    const r = paneEl.getBoundingClientRect();
    if (other) {
      const s = paneEl.querySelector('.ed.second').getBoundingClientRect();
      return (app.splitVertical ? e.clientY >= s.top : e.clientX >= s.left) ? 'second' : 'first';
    }
    return (app.splitVertical ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2) ? 'second' : 'first';
  }
  function dragOver(e) {
    if (!draggingSheets(e) || !paneEl) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    dropZone = zoneAt(e);
  }
  function dragLeave(e) {
    if (!dropZone || !paneEl) return;
    const r = paneEl.getBoundingClientRect();
    if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) dropZone = null;
  }
  function drop(e) {
    if (!draggingSheets(e) || !paneEl) return;
    e.preventDefault();
    e.stopPropagation();
    const path = ui.drag.paths[0], zone = zoneAt(e);
    ui.drag = null;
    dropZone = null;
    if (!path || !store.exists(path)) return;
    if (zone === 'second') { if (pair) app.translation = false; app.second = path; }
    else openSheet(path);
    persist();
  }
  // the second editor kept with the rest of the window, however it was opened or closed (the list's ⌥-click
  // and menu, Show Outline, Swap, its ×), so it's there again next time
  $effect(() => { app.second; untrack(persist); });
  $effect(() => {
    const end = () => { dropZone = null; };
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end);
    return () => { window.removeEventListener('dragend', end); window.removeEventListener('drop', end); };
  });

  export function focus() { if (first) first.focus(); }
  export function search() { if (first) first.doSearch(); }
  export function activeView() { return first ? first.getView() : null; }
  /** The editor the menus' text commands go to: the second when it has the cursor. */
  export function activeEditor() {
    const b = secondEditor && secondEditor.getView && secondEditor.getView();
    return b && b.hasFocus ? secondEditor : first;
  }
  /** ⌥⌘← / ⌥⌘→: from one editor to the other in the split view. */
  export function switchEditor() {
    const a = first && first.getView(), b = secondEditor && secondEditor.getView();
    if (!a || !b) return false;
    (a.hasFocus ? b : a).focus();
    return true;
  }

  let secondEditor = $state(null);
  let counts = $state(null);
  // translation mode: the two sides' paragraphs kept level (editor/align.js)
  $effect(() => {
    if (!pair) { counts = null; return; }
    app.version;
    const a = first && first.getView(), b = secondEditor && secondEditor.getView();
    if (!a || !b) return;
    const [orig, trans] = pair.side === 'original' ? [a, b] : [b, a];
    let stop = null;
    import('../editor/align.js').then((m) => { stop = m.alignViews(orig, trans, (c) => { counts = c; }); });
    return () => { if (stop) stop(); };
  });
</script>

<div class="pane" class:split={!!other} class:vertical={app.splitVertical} bind:this={paneEl}
  role="presentation" ondragovercapture={dragOver} ondragentercapture={dragOver} ondragleavecapture={dragLeave} ondropcapture={drop}>
  <div class="ed first" style:flex={other ? `${share} 1 0` : null}>
    {#if other}
      <div class="strip">
        <span class="name">{firstName}</span>
        <span class="count"><Counter which="main" /></span>
      </div>
    {/if}
    <div class="body">
    {#if !sheets.length}
      <div class="none">No Sheet Selected</div>
    {:else if ink}
      <div class="inkpane" class:typing={app.inkTyping}>
        <div class="inkside">
          {#key ink.drawing}<InkPage inkPath={ink.drawing} svgPath={ink.picture} sheet={ink.sheet} typing={app.inkTyping} ontype={() => (app.inkTyping = !app.inkTyping)} />{/key}
        </div>
        {#if app.inkTyping}<div class="textside"><Editor bind:this={first} path={ink.sheet} {register} counted="main" /></div>{/if}
      </div>
    {:else if sheets.length === 1}
      <Editor bind:this={first} path={sheets[0]} {register} counted="main" />
    {:else}
      <div class="stack scroll">
        {#each sheets as p, i (p)}
          {#if i > 0}<div class="stack-sep"></div>{/if}
          {#if i === 0}
            <Editor bind:this={first} path={p} stacked {register} onactive={(q) => { if (q && q !== app.sheet) { app.sheet = q; } }} />
          {:else}
            <Editor path={p} stacked {register} onactive={(q) => { if (q && q !== app.sheet) { app.sheet = q; } }} />
          {/if}
        {/each}
      </div>
    {/if}
    </div>
  </div>
  {#if other}
    <div class="divider" role="separator" aria-orientation={app.splitVertical ? 'horizontal' : 'vertical'} aria-label="Editor sizes"
      onpointerdown={dragDivider} ondblclick={() => { app.split = 0.5; persist(); }}></div>
    <div class="ed second" class:dim={app.dimSecond} style:flex={`${1 - share} 1 0`}>
      <div class="strip">
        <span class="name">{secondName}{counts && counts.lines ? ` · ${counts.done} of ${counts.lines} paragraphs` : ''}</span>
        <span class="count"><Counter which="second" /></span>
        <button class="sb" title="Second editor" onclick={(e) => menuUnder(e.currentTarget, [
          { label: 'Swap Editors', action: () => { const a = app.sheet; openSheet(other); app.second = a; } },
          { label: app.splitVertical ? 'Arrange Left/Right' : 'Arrange Top/Bottom', action: () => { app.splitVertical = !app.splitVertical; persist(); } },
          { label: 'Even Sizes', disabled: share === 0.5, action: () => { app.split = 0.5; persist(); } },
          { label: 'Dim Second Editor', checked: !!app.dimSecond, action: () => { app.dimSecond = !app.dimSecond; persist(); } },
        ], 'right')}><Icon name="circle-ellipsis" size={15} /></button>
        <button class="sb" title={pair ? 'Close Translation Mode' : 'Close Second Editor'} onclick={() => { app.second = null; app.translation = false; persist(); }}><Icon name="x" size={15} /></button>
      </div>
      <div class="body">
      {#key other}
        <Editor bind:this={secondEditor} path={other} {register} counted="second" />
      {/key}
      </div>
    </div>
  {/if}
  {#if dropZone}
    <div class="dropzone {dropZone}" class:vertical={app.splitVertical} style:--share={other ? share : 0.5} aria-hidden="true">
      <span>{dropZone === 'second' ? (other ? 'Open Here' : 'Open Beside') : 'Open'}</span>
    </div>
  {/if}
</div>

<style>
  .pane { height: 100%; display: flex; min-height: 0; min-width: 0; position: relative; }
  .pane.vertical { flex-direction: column; }
  .ed { flex: 1; min-width: 0; min-height: 0; position: relative; display: flex; flex-direction: column; }
  .body { flex: 1; min-height: 0; position: relative; }
  .ed.second.dim { opacity: 0.6; }
  .ed.second.dim:focus-within { opacity: 1; }
  /* split: each editor's name and count in a strip above its text */
  .strip { flex: none; height: 30px; display: flex; align-items: center; gap: 4px; padding: 0 8px 0 16px; min-width: 0; }
  .name { font-size: 11px; font-weight: 600; color: var(--section); text-transform: uppercase; letter-spacing: 0.05em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
  .count { margin-left: auto; display: flex; align-items: center; min-width: 0; flex: 0 1 auto; }
  :global(html.moshe-focus) .strip { display: none; }   /* focus mode: only the page */
  .sb { border: 0; background: none; color: var(--icon-dim); display: flex; padding: 4px; border-radius: 5px; flex: none; }
  .sb:hover { color: var(--icon); background: var(--hint-bg); }
  /* the line between them, a few points either side of it to drag */
  .divider { flex: none; width: 1px; background: var(--sep); position: relative; z-index: 3; cursor: col-resize; touch-action: none; }
  .divider::before { content: ''; position: absolute; top: 0; bottom: 0; left: -4px; right: -4px; }
  .vertical > .divider { width: auto; height: 1px; cursor: row-resize; }
  .vertical > .divider::before { top: -4px; bottom: -4px; left: 0; right: 0; }
  .divider:hover, :global(html.resizing) .divider, :global(html.resizing-rows) .divider { background: var(--accent, #f5b31f); }
  @media (pointer: coarse) { .divider::before { left: -10px; right: -10px; } .vertical > .divider::before { top: -10px; bottom: -10px; left: 0; right: 0; } }
  :global(html.resizing-rows), :global(html.resizing-rows *) { cursor: row-resize !important; user-select: none !important; -webkit-user-select: none !important; }
  /* a sheet dragged over: where it will open */
  .dropzone { position: absolute; z-index: 20; pointer-events: none; display: flex; align-items: center; justify-content: center;
    background: color-mix(in srgb, var(--accent, #f5b31f) 10%, transparent); border: 2px solid var(--accent, #f5b31f); border-radius: 10px; margin: 6px; }
  .dropzone.first { left: 0; top: 0; bottom: 0; width: calc(var(--share) * 100% - 12px); }
  .dropzone.second { right: 0; top: 0; bottom: 0; width: calc((1 - var(--share)) * 100% - 12px); }
  .dropzone.vertical.first { right: 0; width: auto; bottom: auto; height: calc(var(--share) * 100% - 12px); }
  .dropzone.vertical.second { left: 0; width: auto; top: auto; height: calc((1 - var(--share)) * 100% - 12px); }
  .dropzone span { font-size: 13px; font-weight: 600; color: var(--on-accent, #1d1d1f); background: var(--accent, #f5b31f); padding: 5px 12px; border-radius: 14px; }
  .inkpane { height: 100%; display: flex; }
  .inkside { flex: 1; min-width: 0; min-height: 0; }
  .textside { flex: 1; min-width: 0; min-height: 0; border-left: 1px solid var(--sep); position: relative; }
  /* upright, or a narrow window: the page above, the text below */
  @media (max-aspect-ratio: 1/1) { .inkpane.typing { flex-direction: column; } .inkpane.typing .textside { border-left: 0; border-top: 1px solid var(--sep); } }
  .none { height: 100%; display: flex; align-items: center; justify-content: center; font-size: 27px; color: #b8b8b8; font-weight: 400; }
  .stack { height: 100%; padding: 40px 0 40vh; }
  .stack-sep { max-width: calc(var(--ed-width, 64) * 0.51em); margin: 18px auto; border-top: 1px dashed var(--sep-strong); font-size: 16px; }
</style>
