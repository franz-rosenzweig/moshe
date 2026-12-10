<script>
  // The counter and the goal ring, in a bar above the text: what an editor counts
  // (lib/counter.svelte.js), `which` says whose. A click on the count counts
  // something else; a click on the ring shows the goal.
  import { app, prefs } from '../lib/state.svelte.js';
  import { goalFor } from '../lib/actions.js';
  import { counters } from '../lib/counter.svelte.js';

  let { which = 'main' } = $props();
  const counter = $derived(counters[which]);

  const COUNTERS = ['words', 'characters', 'sentences', 'paragraphs', 'pages'];
  const GOAL_UNIT = { words: 'words', characters: 'characters', 'characters-no-spaces': 'characters', sentences: 'sentences', paragraphs: 'paragraphs', lines: 'lines', pages: 'pages', 'reading-time': 'min' };
  const GOAL_TYPE = { 'at-least': 'at least', 'at-most': 'at most', about: 'about', daily: 'every day' };
  let goalPop = $state(null);
</script>

{#if prefs.showCounter && counter.text}
  <button class="counter" class:sel={counter.sel} title="Click to count something else"
    onclick={() => { app.counter = COUNTERS[(COUNTERS.indexOf(app.counter) + 1) % COUNTERS.length]; }}>{counter.text}</button>
{/if}
{#if counter.goal}
  {@const g = counter.goal.g}
  <button class="goalring" class:done={g.reached} class:over={g.over} style="--p:{Math.min(1, g.fraction)}" title="Goal"
    aria-label="Goal: {g.value.toLocaleString()} of {g.target.toLocaleString()}" onclick={(e) => { goalPop = e.currentTarget.getBoundingClientRect(); }}></button>
{/if}

{#if goalPop && counter.goal}
  {@const g = counter.goal.g}
  {@const goal = counter.goal.goal}
  <div class="scrim" onmousedown={() => (goalPop = null)} role="presentation"></div>
  <div class="goalpop popover" role="dialog" aria-label="Goal" style="left:{Math.max(8, Math.min(goalPop.left + goalPop.width / 2 - 100, innerWidth - 208))}px;top:{goalPop.bottom + 8}px">
    <div class="bigring" class:done={g.reached} class:over={g.over}>
      <svg viewBox="0 0 150 150" aria-hidden="true">
        <circle class="disc" cx="75" cy="75" r="61" />
        <circle class="arc" cx="75" cy="75" r="68" pathLength="100" stroke-dasharray="{Math.max(0.01, Math.min(1, g.fraction) * 100)} 100" transform="rotate(-90 75 75)" />
      </svg>
      <div><small>{g.reached ? 'Done' : 'Already'}</small><b>{g.value.toLocaleString()}</b><small>{GOAL_UNIT[goal.metric] || 'words'}</small></div>
    </div>
    <p>of {GOAL_TYPE[goal.type] || ''}<br /><b>{g.target.toLocaleString()}</b> {GOAL_UNIT[goal.metric] || 'words'}{#if goal.deadline}<br /><span class="dim">by {goal.deadline}{#if g.perDay !== undefined} · {g.perDay.toLocaleString()} a day{/if}</span>{/if}</p>
    <button class="link" onclick={() => { const path = counter.path; goalPop = null; goalFor({ sheet: true, path, goal }); }}>Edit Goal…</button>
  </div>
{/if}

<style>
  .counter {
    flex: 0 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
    border: 0; background: none; color: var(--muted); font-size: 13px; padding: 2px 6px; margin-right: 2px; border-radius: 4px; cursor: default; font-variant-numeric: tabular-nums;
  }
  .counter.sel { color: var(--accent-fg); }
  .counter:hover { background: var(--hint-bg); }
  .goalring { flex: none; width: 15px; height: 15px; margin: 0 8px 0 2px; border-radius: 50%; border: 0; padding: 0; cursor: default;
    background: conic-gradient(#0a84ff calc(var(--p) * 360deg), var(--sel-grey) 0); -webkit-mask: radial-gradient(circle, transparent 3.5px, #000 4px); mask: radial-gradient(circle, transparent 3.5px, #000 4px); }
  .goalring.done { background: #34c759; }
  .goalring.over { background: #ff3b30; }
  .scrim { position: fixed; inset: 0; z-index: 49; }
  .goalpop { position: fixed; z-index: 50; width: 200px; padding: 16px 12px 12px; background: var(--hud-bg, var(--popover-bg)); display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; font-size: 13px; }
  .goalpop p { margin: 0; line-height: 1.4; }
  .goalpop .dim { color: var(--muted); font-size: 11px; }
  .goalpop .link { border: 0; background: none; color: #0a84ff; font-size: 12px; padding: 0; }
  .bigring { width: 150px; height: 150px; position: relative; --ring: #0a84ff; }
  .bigring.done { --ring: #34c759; }
  .bigring.over { --ring: #ff3b30; }
  .bigring svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .bigring .disc { fill: color-mix(in srgb, var(--ring) 14%, transparent); }
  .bigring .arc { fill: none; stroke: var(--ring); stroke-width: 12; stroke-linecap: round; }
  .bigring > div { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .bigring b { font-size: 34px; font-weight: 400; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .bigring small { font-size: 12px; }
</style>
