<script lang="ts">
  import { onMount } from "svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { shouldStartTitlebarDrag } from "@/lib/titlebarDrag";
  import { commandGetCollectionElement } from "@/lib/command";
  import { PLAY_MEMO_TRANSPARENCY_KEY, readPlayMemoTransparency } from "@/lib/playMemoTransparency";

  export let gameId: number;
  const key = `smde_memo-${gameId}`;
  let title = `作品 #${gameId}`;
  let text = localStorage.getItem(key) ?? "";
  let failed = false;
  let editor: HTMLTextAreaElement;
  let transparency = readPlayMemoTransparency();

  onMount(() => {
    editor.focus();
    editor.setSelectionRange(text.length, text.length);
    editor.scrollTop = editor.scrollHeight;
    void commandGetCollectionElement(gameId)
      .then((game) => { title = game.gamename || title; })
      .catch((error) => console.warn("Failed to load memo title", error));
  });

  function drag(event: MouseEvent & { currentTarget: HTMLElement }) {
    if (!shouldStartTitlebarDrag(event, event.currentTarget)) return;
    const win = getCurrentWindow();
    const action = event.detail === 2 ? win.toggleMaximize() : win.startDragging();
    void action.catch((error) => console.error("Play memo window", error));
  }

  function save(value: string) {
    text = value;
    try {
      localStorage.setItem(key, text);
      failed = false;
    } catch {
      failed = true;
    }
  }

  function receive(event: StorageEvent) {
    if (event.key === PLAY_MEMO_TRANSPARENCY_KEY || event.key === null) {
      transparency = readPlayMemoTransparency();
    }
    if (!failed && event.key === key) text = localStorage.getItem(key) ?? "";
  }
</script>

<svelte:window on:storage={receive} on:focus={() => editor?.focus()} />

<section data-design-memo aria-label="プレイメモ" style:--memo-opacity={(100 - transparency) / 100}>
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <header on:mousedown={drag}>
    <h1 title={title}>{title}</h1>
    {#if !failed}
      <span class="saved" title="自動保存">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.5" /></svg>
        保存済み
      </span>
    {/if}
  </header>
  <textarea bind:this={editor} aria-label="メモの本文" spellcheck="false"
    placeholder="感想や考察、覚えておきたいことをメモ…" value={text}
    on:input={(event) => save(event.currentTarget.value)} />
  {#if failed}
    <button class="retry" type="button" on:click={() => save(text)}>保存できませんでした。再試行</button>
  {/if}
</section>

<style>
  section {
    --ink: 250 250 252;
    --glass: 25 26 32;
    --glint: #ffffff32;
    --tint: #ffd77a;
    box-sizing: border-box;
    height: 100vh;
    display: flex;
    flex-direction: column;
    border-radius: 12px;
    overflow: hidden;
    color: rgb(var(--ink));
    background:
      linear-gradient(145deg, rgb(255 255 255 / calc(.095 * var(--memo-opacity))), transparent 55%),
      rgb(var(--glass) / var(--memo-opacity));
    box-shadow: inset 0 0 0 1px var(--glint), inset 0 1px 0 #ffffff18;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Yu Gothic UI", sans-serif;
  }
  :global(html[data-theme="light"]) section {
    --ink: 30 30 36;
    --glass: 250 250 252;
    --glint: #ffffffaa;
    --tint: #996700;
  }
  header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 14px;
    align-items: center;
    min-height: 46px;
    padding: 0 20px;
    background: rgb(var(--ink) / calc(.06 * var(--memo-opacity)));
    box-shadow: inset 0 -1px rgb(var(--ink) / .08);
    cursor: default;
  }
  h1 {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    letter-spacing: .025em;
    font-size: 13px;
    font-weight: 600;
  }
  .saved {
    display: flex;
    justify-self: end;
    align-items: center;
    gap: 3px;
    padding-right: 1px;
    color: rgb(var(--ink) / .72);
    font-size: 10px;
  }
  .saved svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
  textarea {
    flex: 1;
    min-height: 0;
    resize: none;
    margin: 4px 6px 8px;
    padding: 12px 15px;
    border: none;
    outline: none;
    background: transparent;
    caret-color: var(--tint);
    font: inherit;
    color: inherit;
    font-size: 15px;
    line-height: 1.85;
    letter-spacing: .025em;
  }
  textarea::selection { background: #dfa93366; }
  textarea::placeholder { color: rgb(var(--ink) / .58); }
  .retry { border: none; background: transparent; padding: 10px; color: var(--tint); font-size: 13px; }
</style>
