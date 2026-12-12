<script lang="ts">
  import Sidebar from "@/components/Sidebar/Sidebar.svelte";
  import ATabList from "@/components/Tab/ATabList.svelte";
  import { showSidebar } from "@/store/showSidebar";
  import { tabs } from "@/store/tabs";
  import { location } from "svelte-spa-router";

  let previousPath = $location;
  $: if (previousPath !== $location) {
    previousPath = $location;
    if (window.matchMedia?.("(max-width: 760px)")?.matches) showSidebar.set(false);
  }
  export let hideChrome = false;
</script>

<div class="app-frame w-full h-full bg-transparent" class:single={hideChrome}>
  {#if !hideChrome && $showSidebar}
    <button class="scrim" aria-label="サイドバーを閉じる" on:click={() => showSidebar.set(false)}></button>
  {/if}
  <div class="catalog-pane h-full min-h-0" class:hidden={hideChrome}><Sidebar redesigned catalogOnly /></div>
  <div
    class="h-full min-w-0 min-h-0 flex flex-col overflow-hidden"
  >
    <div class:hidden={hideChrome || !$tabs.length}><ATabList /></div>
    <div class="relative flex-1 min-h-0 min-w-0 w-full">
      <slot />
    </div>
  </div>
</div>

<style>
  .app-frame { display:grid; grid-template-columns:auto minmax(0,1fr); grid-template-rows:minmax(0,1fr); }
  .app-frame.single { grid-template-columns:minmax(0,1fr); }
  .scrim { display:none; }
  .catalog-pane :global(.library-sidebar) { max-width: min(48vw, 800px); }
  .catalog-pane :global(.library-heading-inner) { padding:6px 5px; background:transparent; border:none; }
  .catalog-pane :global(.library-heading-inner > div) { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; }
  .catalog-pane :global(.library-heading-inner .truncate) { font-size:16px; font-weight:700; }
  .catalog-pane :global(.library-filters summary) { cursor:pointer; padding:6px 8px; color:rgb(var(--color-text-tertiary)); font-size:12px; }
  .catalog-pane :global(.library-item) { padding-block:7px; border-radius:4px; }
  .catalog-pane :global(.library-item:hover) { background:rgb(var(--color-bg-tertiary)); }
  @media(max-width:760px) {
    .app-frame { grid-template-columns:minmax(0,1fr); }
    .catalog-pane { position:absolute; left:0; top:0; z-index:41; background:rgb(var(--color-bg-secondary)); }
    .catalog-pane :global(.library-sidebar) { max-width:85vw; }
    .scrim { display:block; position:absolute; inset:0; background:#0008; z-index:40; }
  }
</style>
