<script lang="ts">
  import DesktopNavigation from "@/components/Sidebar/DesktopNavigation.svelte";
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
  <div class="catalog-pane h-full min-h-0" class:hidden={hideChrome} class:collapsed={!$showSidebar}>
    <Sidebar redesigned desktop />
    {#if !hideChrome && !$showSidebar}
      <div class="nav-rail">
        <DesktopNavigation iconsOnly />
        <DesktopNavigation tools iconsOnly />
      </div>
    {/if}
  </div>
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
  .catalog-pane :global(.library-sidebar) { max-width: min(42vw, 800px); background: rgb(var(--color-bg-secondary)); }
  .catalog-pane :global(nav) { display: grid; gap: 3px; margin: 0 12px; padding: 16px 0; }
  .catalog-pane :global(.library-navigation) { border-bottom: 1px solid var(--color-border-primary); }
  .catalog-pane :global(.library-tools) { border-top: 1px solid var(--color-border-primary); padding-block: 10px; }
  .catalog-pane :global(nav > *) { display:flex; align-items:center; text-align:left; gap:12px; background:transparent; padding:10px 12px; border-radius:7px; font-size:14px; font-weight:500; line-height:20px; color:rgb(var(--color-text-secondary)); }
  .catalog-pane :global(nav span) { width:20px; height:20px; }
  .catalog-pane :global(nav > :not(.nav-current) svg), .catalog-pane :global(nav > :not(.nav-current) span) { color: rgb(var(--color-text-tertiary)); }
  .catalog-pane :global(.library-item) { padding:8px 10px; margin-inline:12px; border-radius:6px; }
  .catalog-pane :global(.library-item img), .catalog-pane :global(.library-item .initial) { width:24px; height:24px; border-radius:5px; }
  .catalog-pane :global(.library-item .truncate) { font-size:13px; font-weight:400; }
  .catalog-pane :global(.library-item:has([aria-current="page"])) { background:var(--selection); }
  .catalog-pane :global(.library-item:hover),.catalog-pane :global(nav > *:hover) { background:rgb(var(--color-bg-tertiary)); }
  .catalog-pane :global(nav .nav-current) { background: var(--selection); color: var(--highlight); font-weight:600; }
  .catalog-pane.collapsed :global(.library-sidebar) { display: none; }
  .nav-rail {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    height: 100%;
    width: 65px;
    overflow-y: auto;
    scrollbar-width: none;
    border-right: 1px solid var(--color-border-primary);
    background: rgb(var(--color-bg-secondary));
  }
  .catalog-pane .nav-rail :global(nav) { margin: 0; padding: 12px 0; gap: 6px; justify-items: center; border: 0; }
  .catalog-pane .nav-rail :global(nav > *) {
    justify-content: center;
    width: 42px;
    height: 42px;
    padding: 0;
    border-radius: 10px;
  }
  .catalog-pane .nav-rail :global(nav > :hover svg),
  .catalog-pane .nav-rail :global(nav > :hover span) { color: rgb(var(--color-text-primary)); }
  .catalog-pane .nav-rail :global(.nav-current) { position: relative; }
  .catalog-pane .nav-rail :global(.nav-current)::before {
    content: "";
    position: absolute;
    left: -11px;
    width: 3px;
    height: 20px;
    border-radius: 0 3px 3px 0;
    background: var(--highlight);
  }
  @media(max-height:560px) {
    .catalog-pane :global(nav) { padding: 4px 0; }
    .catalog-pane :global(nav > *) { padding-block:5px; }
  }
  @media(max-width:760px) {
    .app-frame { grid-template-columns:minmax(0,1fr); }
    .nav-rail { display:none; }
    .catalog-pane { position:absolute; left:0; top:0; z-index:41; background:rgb(var(--color-bg-secondary)); }
    .catalog-pane :global(.library-sidebar) { max-width:85vw; }
    .scrim { display:block; position:absolute; inset:0; background:#0008; z-index:40; }
  }
</style>
