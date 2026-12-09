// The counter and goal ring sit in a bar, never over the text: the main sheet's in the
// editor's top bar (App.svelte), the second editor's in its own strip (EditorPane).
// Each editor with `counted` (Editor.svelte) says here what its Counter shows; `owner`
// is that editor, so one going away clears only what it put here.
const empty = () => ({ text: '', sel: false, goal: null, path: null, owner: null });
export const counters = $state({ main: empty(), second: empty() });
export const clearCounter = (which, owner) => { if (counters[which].owner === owner) counters[which] = empty(); };
