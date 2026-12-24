<script lang="ts">
  import { onMount } from "svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { commandGetCollectionElement } from "@/lib/command";

  export let gameId: number;
  const key = `smde_memo-${gameId}`;
  let title = `作品 #${gameId}`;
  let text = localStorage.getItem(key) ?? "";
  let failed = false;
  let editor: HTMLTextAreaElement;

  onMount(() => {
    editor.focus();
    editor.setSelectionRange(text.length, text.length);
    editor.scrollTop = editor.scrollHeight;
    void commandGetCollectionElement(gameId)
      .then((game) => { title = game.gamename || title; })
      .catch((error) => console.warn("Failed to load memo title", error));
  });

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
    if (!failed && event.key === key) text = localStorage.getItem(key) ?? "";
  }
</script>

<svelte:window on:storage={receive} />

<section data-design-memo aria-label="プレイメモ">
  <header>
    <LibraryIcon name="note" size={17} />
    <h1 title={title}>{title}</h1>
    {#if !failed}<span>{text ? "保存済み" : "自動保存"}</span>{/if}
  </header>
  <textarea bind:this={editor} aria-label="メモの本文" spellcheck="false"
    placeholder="セーブ位置や次の目標などをメモ…" value={text}
    on:input={(event) => save(event.currentTarget.value)} />
  {#if failed}
    <button type="button" on:click={() => save(text)}>保存できませんでした。再試行</button>
  {/if}
</section>

<style>
  section {
    box-sizing: border-box;
    height: 100vh;
    display: flex;
    flex-direction: column;
    padding: 0 18px;
    background: rgb(var(--color-bg-primary));
    color: rgb(var(--color-text-primary));
    --accent: var(--highlight, rgb(var(--color-text-link)));
  }
  header {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 46px;
    border-bottom: 1px solid var(--color-border-primary);
    color: var(--accent);
  }
  h1 {
    flex: 1;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: rgb(var(--color-text-primary));
    font-size: 13px;
    font-weight: 600;
  }
  span { color: rgb(var(--color-text-secondary)); font-size: 11px; }
  textarea {
    flex: 1;
    min-height: 0;
    resize: none;
    padding: 14px 0;
    border: none;
    outline: none;
    background: transparent;
    caret-color: var(--accent);
    font: inherit;
    color: inherit;
    font-size: 15px;
    line-height: 1.85;
    letter-spacing: .025em;
  }
  textarea:focus-visible { box-shadow: inset 0 1px var(--accent); }
  textarea::placeholder { color: rgb(var(--color-text-tertiary)); }
  button { padding: 8px; color: var(--accent); font-size: 13px; }
</style>
