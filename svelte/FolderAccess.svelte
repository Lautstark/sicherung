<script lang="ts">
  /**
   * The folder-access notice for a product's main screen. `src/folder-access.ts`
   * beside it has the words, the gates and the reason this exists beside
   * `DatenPanel` rather than instead of it.
   *
   * Draws nothing while no gate waits. While one does: the sentences, the hint
   * about the browser's own dialog, and one button that asks for every waiting
   * folder inside the same click (`askAll`). Once the browser has granted at
   * least one, `restored` gets the gates that came back, and the product reads
   * its folder again and redraws — the person is looking at an old copy until
   * it does.
   *
   * The gates are read, not stored: each one is subscribed to, and a change
   * only bumps a counter the sentences are derived from. A gate is a plain
   * object whose `waiting()` answers from the provider's own state, so the
   * counter is the whole of what is reactive here — the shape conventions.md
   * §6 asks for wherever the thing being watched is not a rune.
   *
   * Everything comes from `../dist`, for `BackupPanel.svelte`'s reason.
   */
  import { askAll, sayFor, type Gate, type PanelLang } from '../dist/folder-access.js';
  import { WORDS } from '../dist/folder-access.js';

  let {
    gates,
    restored,
    lang = 'de',
    id,
  }: {
    gates: readonly Gate[];
    /** The browser said yes to these. The product pulls from them and redraws. */
    restored?: (granted: Gate[]) => unknown;
    lang?: PanelLang;
    id?: string;
  } = $props();

  /* Written from a plain counter and never read back here: an `Ablage` calls
     its listener inside `subscribe`, so `moved += 1` would read the rune in the
     very effect that writes it, and Svelte loops on that. */
  let moved = $state.raw(0);
  let moves = 0;
  const bump = () => { moved = ++moves; };
  $effect(() => {
    const stops = gates.map((gate) => gate.subscribe(bump));
    return () => { for (const stop of stops) stop(); };
  });

  let working = $state(false);
  let refused = $state(false);

  const said = $derived.by(() => {
    void moved;
    return sayFor(
      gates.flatMap((gate) => {
        const waiting = gate.waiting();
        return waiting ? [{ holds: gate.holds, waiting }] : [];
      }),
      lang,
    );
  });

  /* Not async itself: `askAll` has to be called before anything is awaited, so
     every request reaches the browser while the click still counts as one. */
  function press(): void {
    if (working) return;
    working = true;
    refused = false;
    const asked = gates.filter((gate) => gate.waiting() !== null).length;
    void askAll(gates)
      .then(async (granted) => {
        refused = granted.length < asked;
        if (granted.length) await restored?.(granted);
      })
      .catch((error: unknown) => { console.error(error); })
      .finally(() => { working = false; bump(); });
  }
</script>

{#if said}
  <div {id} class="notice bad access">
    <div class="access__says">
      <b>{said.lines[0]}</b>
      {#each said.lines.slice(1) as line (line)}<span>{line}</span>{/each}
      {#if said.hint}<span class="access__hint">{said.hint}</span>{/if}
      {#if refused && !working}<span class="access__hint">{WORDS[lang].refused}</span>{/if}
    </div>
    <button type="button" class="btn sm primary" disabled={working}
      onclick={press}>{working ? WORDS[lang].asking : said.button}</button>
  </div>
{/if}
