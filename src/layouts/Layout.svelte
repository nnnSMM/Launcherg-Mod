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
  .catalog-pane :global(nav) {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
    margin: 0 12px;
    padding: 14px 0;
  }
  .catalog-pane :global(.library-navigation) { border-bottom: 1px solid var(--color-border-primary); }
  .catalog-pane :global(.library-tools) { border-top: 1px solid var(--color-border-primary); padding-block: 10px; }
  .catalog-pane :global(nav > *) {
    position: relative;
    display: flex;
    align-items: center;
    text-align: left;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 7px;
    font-size: 14px;
    font-weight: 500;
    line-height: 20px;
    color: rgb(var(--color-text-secondary));
    background: transparent;
    transition: color 120ms ease, background-color 120ms ease;
  }
  .catalog-pane :global(nav > :not(.nav-current, :hover, :focus-visible) svg) { color: rgb(var(--color-text-tertiary)); }
  .catalog-pane :global(.external) { margin-left: auto; color: rgb(var(--color-text-tertiary)); }
  .catalog-pane :global(.library-item) { padding: 0; margin-inline: 12px; border-radius: 8px; }
  .catalog-pane :global(.library-item[aria-hidden]) { padding-inline: 10px; }
  .catalog-pane :global(.library-item a) { height: 40px; padding-inline: 10px; border-radius: inherit; }
  .catalog-pane :global(.library-item a:focus-visible) { outline-offset: -2px; }
  .catalog-pane :global(.library-item img), .catalog-pane :global(.library-item .initial) {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    outline: 1px solid var(--color-border-primary);
    outline-offset: -1px;
  }
  .catalog-pane :global(.library-item .truncate) { font-size: 13px; font-weight: 400; }
  .catalog-pane :global(.library-item:hover), .catalog-pane :global(nav > *:hover) {
    background: rgb(var(--color-bg-tertiary));
    color: rgb(var(--color-text-primary));
  }
  .catalog-pane :global(.library-item:active), .catalog-pane :global(nav > *:active) { background: rgb(var(--color-bg-button-hover)); }
  .catalog-pane :global(.library-item:has([aria-current="page"])), .catalog-pane :global(nav .nav-current) {
    background: var(--selection);
    color: var(--highlight);
    font-weight: 600;
  }
  .catalog-pane :global(.library-item [aria-current="page"] .truncate) { color: var(--highlight); font-weight: 600; }
  .catalog-pane :global(.current-marker), .catalog-pane .nav-rail :global(.nav-current)::before {
    position: absolute;
    left: 0;
    width: 3px;
    height: 18px;
    border-radius: 0 3px 3px 0;
    background: var(--highlight);
    pointer-events: none;
  }
  .catalog-pane .nav-rail :global(.nav-current)::before { content: ""; left: -11px; height: 20px; }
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
  .catalog-pane :global(.library-sidebar.narrow nav) { margin-inline: 9px; }
  .catalog-pane :global(.library-sidebar.narrow nav > *) { padding-inline: 9px; gap: 8px; font-size: 13px; }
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
