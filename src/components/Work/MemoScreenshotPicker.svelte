<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import ScreenshotGrid from "@/components/ScreenshotWindow/ScreenshotGrid.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { commandGetAllScreenshots } from "@/lib/command";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";

  export let gameId: number;
  const dispatch = createEventDispatcher<{ select: string; close: void }>();
  function load() {
    return commandGetAllScreenshots().catch((error) => {
      reportError("memo.screenshots.load", error);
      throw error;
    });
  }
  let request = load();
  let allGames = false;
  let scrollTop = 0;
  let viewportHeight = 0;
  let contentWidth = 0;
  $: gamesById = new Map($sidebarCollectionElements.map((game) => [game.id, game]));

  function show(dialog: HTMLDialogElement) {
    dialog.showModal();
  }

  function setScope(all: boolean) {
    if (all === allGames) return;
    allGames = all;
    scrollTop = 0;
  }
</script>

<dialog aria-label="スクリーンショットを挿入" use:show on:close={() => dispatch("close")} on:keydown|stopPropagation>
  <header>
    <h2>スクリーンショットを挿入</h2>
    <button type="button" aria-label="閉じる" on:click={() => dispatch("close")}><LibraryIcon name="close" /></button>
  </header>
  {#await request}
    <p role="status">スクリーンショットを読み込み中…</p>
  {:then shots}
    {@const visible = allGames ? shots : shots.filter((shot) => shot.gameId === gameId)}
    <div class="scope">
      <button type="button" aria-pressed={!allGames} on:click={() => setScope(false)}>この作品</button>
      <button type="button" aria-pressed={allGames} on:click={() => setScope(true)}>全作品</button>
      <span>{visible.length}枚</span>
    </div>
    {#key allGames}
      <div class="gallery" bind:clientWidth={contentWidth} bind:clientHeight={viewportHeight}
        on:scroll={(event) => scrollTop = event.currentTarget.scrollTop}>
        <ScreenshotGrid screenshots={visible} {gamesById} {scrollTop} {viewportHeight} {contentWidth}
          filtered={!allGames && shots.length > 0}
          on:clearFilter={() => setScope(true)}
          on:clickScreenshot={(event) => dispatch("select", event.detail.filename)} />
      </div>
    {/key}
  {:catch error}
    <p role="alert">
      {getFriendlyErrorMessage(error, "スクリーンショットを読み込めませんでした")}
      <button type="button" on:click={() => request = load()}>再読み込み</button>
    </p>
  {/await}
</dialog>

<style>
  dialog {
    width: min(1010px, 92vw);
    height: min(760px, 86vh);
    margin: auto;
    padding: 20px;
    overflow: hidden;
    border: 1px solid var(--color-border-primary);
    border-radius: 14px;
    background: rgb(var(--color-bg-primary));
    color: rgb(var(--color-text-primary));
    box-shadow: 0 18px 60px #0005;
  }
  dialog[open] { display: flex; flex-direction: column; gap: 14px; }
  dialog::backdrop { background: #080a1080; }
  header, .scope { display: flex; align-items: center; gap: 6px; }
  h2 { flex: 1; font-size: 17px; font-weight: 600; }
  button { background: transparent; border: 0; color: inherit; padding: 7px 12px; border-radius: 7px; font-size: 13px; }
  header button { padding: 8px; }
  button:hover { background: rgb(var(--color-bg-tertiary)); }
  button[aria-pressed="true"] { background: rgba(var(--color-text-link), .14); color: rgb(var(--color-text-link)); font-weight: 600; }
  button:focus-visible { box-shadow: inset 0 0 0 2px rgb(var(--color-text-link)); }
  span, p { color: rgb(var(--color-text-secondary)); font-size: 13px; margin-left: auto; }
  p { margin: auto; text-align: center; }
  .gallery { flex: 1; min-height: 0; overflow: auto; }
</style>
