<script lang="ts">
  import { theme } from "@/store/theme";

  export let title: string;
  export let file: string;
  export let index: number;
  export let total: number;
  export let select: (index: number) => void;
  export let compact = false;

  let visible = false;
  let dialog: HTMLDialogElement;
  let zoomed = false;
  let pan: HTMLElement;
  $: src = `./demo-images/screens/${file}${$theme === "light" ? "-light" : ""}.webp`;

  export function open() {
    visible = true;
    zoomed = false;
  }

  function step(delta: number) {
    zoomed = false;
    select((index + delta + total) % total);
  }

  function handleKeys(event: KeyboardEvent) {
    if (!visible || event.ctrlKey || event.altKey || event.metaKey) return;
    if (zoomed) {
      const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
      const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
      if (!dx && !dy) return;
      pan.scrollBy(dx * 80, dy * 80);
    } else if (event.key === "ArrowLeft") step(-1);
    else if (event.key === "ArrowRight") step(1);
    else return;
    event.preventDefault();
  }

  function show(dialog: HTMLDialogElement) {
    dialog.showModal();
    return { destroy: () => dialog.close() };
  }
</script>

<svelte:window on:keydown={handleKeys} />

<button type="button" class="preview" class:compact aria-label="{title}を拡大表示" aria-haspopup="dialog" on:click={open}>
  <img {src} width="1360" height="900" alt={title} loading={compact ? "lazy" : "eager"} />
</button>

{#if visible}
  <dialog bind:this={dialog} use:show aria-label="画面の拡大表示" on:close={() => visible = false}>
    <div class="controls">
      <button type="button" disabled={total < 2} aria-label="前の画面" on:click={() => step(-1)}><span class="i-iconoir-nav-arrow-left" /></button>
      <span class="position" aria-live="polite"><span>{title}</span><span>{index + 1} / {total}</span></span>
      <button type="button" disabled={total < 2} aria-label="次の画面" on:click={() => step(1)}><span class="i-iconoir-nav-arrow-right" /></button>
      <button type="button" aria-label={zoomed ? "全体を表示" : "さらに拡大"} on:click={() => zoomed = !zoomed}>
        <span class={zoomed ? "i-iconoir-zoom-out" : "i-iconoir-zoom-in"} />
      </button>
      <button type="button" aria-label="閉じる" on:click={() => dialog.close()}><span class="i-material-symbols-close-rounded" /></button>
    </div>
    <div class="pan" class:zoomed bind:this={pan} role="region" aria-label={title}>
      <img {src} width="1360" height="900" alt={title} />
    </div>
  </dialog>
{/if}

<style>
  .preview {
    width: 100%;
    padding: clamp(4px, .6vw, 9px);
    border-radius: 19px;
    background: var(--line);
    border: 1px solid var(--line);
    display: block;
    cursor: zoom-in;
    box-shadow: 0 22px 60px -20px var(--shadow);
  }
  .preview:hover { background: rgba(var(--wash), .32); }
  .preview img { width: 100%; height: auto; border-radius: 11px; }
  .compact { padding: 0; border: none; background: none; box-shadow: 0 18px 50px -16px var(--shadow), 0 0 0 1px var(--line); }
  .compact:hover { outline: 2px solid var(--accent); outline-offset: 3px; }
  .controls, .controls button { display: flex; align-items: center; }
  .controls button { height: 44px; justify-content: center; font-size: 19px; flex: none; }
  .controls button:disabled { opacity: .35; }
  .position { display: flex; align-items: center; justify-content: center; gap: 12px; width: 19em; min-width: 0; text-align: center; line-height: 1.35; }
  .position span:last-child { flex: none; white-space: nowrap; font-variant-numeric: tabular-nums; }
  dialog {
    padding: 0;
    border: none;
    margin: auto;
    width: 100%;
    height: 100%;
    max-height: 100%;
    max-width: 100%;
    background: #080b10;
    color: white;
    overscroll-behavior: contain;
  }
  .controls { background: #171d28; padding: 6px 12px; gap: 8px; font-size: 14px; }
  .controls button { width: 44px; border-radius: 10px; color: #e2eaff; }
  .controls button:hover:not(:disabled) { background: #32394a; }
  :global(html[data-theme="light"]) dialog { background: var(--canvas); color: var(--ink); }
  :global(html[data-theme="light"]) .controls { background: var(--surface); box-shadow: inset 0 -1px var(--line); }
  :global(html[data-theme="light"]) .controls button { color: var(--copy); }
  :global(html[data-theme="light"]) .controls button:hover:not(:disabled) { background: var(--line); color: var(--accent); }
  .controls button:nth-of-type(3) { margin-left: auto; }
  dialog[open] { display: grid; grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); }
  .pan { overflow: auto; overscroll-behavior: contain; }
  .pan img { width: 100%; height: 100%; object-fit: contain; }
  .pan.zoomed img { width: max(1360px, 160vw); height: auto; max-width: none; }
  @media (max-width: 800px) {
    .preview { border-radius: 12px; }
    .preview img { border-radius: 7px; }
    .controls { padding-inline: 4px; gap: 0; font-size: 12px; }
    .position { gap: 5px; }
  }
  @media (max-width: 440px) {
    .position { flex-direction: column; gap: 0; line-height: 1.2; }
  }
</style>
