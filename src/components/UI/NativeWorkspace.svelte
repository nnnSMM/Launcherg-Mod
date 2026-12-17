<script lang="ts">
  import type { NativeLayout } from "@/lib/designPack";
  import type { ComponentType } from "svelte";
  import Sidebar from "@/components/Sidebar/Sidebar.svelte";
  import ATabList from "@/components/Tab/ATabList.svelte";
  import DesktopNavigation from "@/components/Sidebar/DesktopNavigation.svelte";
  import { effectiveCustomDesign } from "@/store/customDesign";
  import { showSidebar } from "@/store/showSidebar";
  export let layout: NativeLayout;
  export let folio = false;
  export let component: ComponentType;
  export let viewProps: Record<string, unknown> = {};
  $: titlebarHasHelp = /data-titlebar-action\s*=\s*["']help["']/.test($effectiveCustomDesign?.titlebar?.html ?? "");
  const closeCatalog = () => showSidebar.set(false);
</script>

<!-- The original desktop arrangements, inside the host-owned native boundary. -->
<div class="desktop-layout grid w-full h-full bg-transparent" class:folio-workspace={folio} class:folio-home-workspace={folio && viewProps.folio === true} class:atelier-layout={layout === "atelier"} class:orbit-layout={layout === "orbit"} class:index-layout={layout === "index"} class:grid-cols-[min-content_1fr]={layout === "glass" || layout === "gallery"}>
  {#if layout === "atelier"}
    <div class="atelier-commandbar"><DesktopNavigation includeShortcuts={folio} />{#if !folio || !titlebarHasHelp}<DesktopNavigation tools helpOnly={folio} />{/if}</div>
  {:else if layout === "orbit"}
    <div class="orbit-rail"><DesktopNavigation compact /><DesktopNavigation tools compact /></div>
  {:else if layout === "index"}
    <div class="index-dock"><DesktopNavigation compact /><DesktopNavigation tools compact /></div>
  {/if}
  <div class="desktop-catalog h-full min-h-0">
    {#if layout === "index" && $showSidebar}
      <button type="button" class="index-catalog-close" aria-label="目録を閉じる" on:click={closeCatalog}><span class="i-material-symbols-close-rounded" aria-hidden="true" /></button>
    {/if}
    <Sidebar redesigned catalogOnly={layout !== "glass" && layout !== "gallery"} rightAligned={(layout === "atelier" && !folio) || layout === "index"} />
  </div>
  <div class="desktop-content h-full min-w-0 min-h-0 flex flex-col overflow-hidden">
    <div class="desktop-tabs"><ATabList /></div>
    <div class="relative flex-1 min-h-0 min-w-0 w-full"><svelte:component this={component} {...viewProps} /></div>
  </div>
</div>

<style>
  .folio-workspace{position:relative;grid-template-columns:min-content minmax(0,1fr)}
  .folio-workspace .desktop-catalog{grid-column:1;border-left:0;border-right:1px solid var(--color-border-primary)}
  .folio-workspace .desktop-content{grid-column:2}
  /* Flatten only the home wrappers into the workspace grid. The player keeps
     its existing data/events while occupying a row beneath both columns. */
  .folio-home-workspace{grid-template-rows:auto auto minmax(0,1fr) auto}
  .folio-home-workspace .desktop-catalog{grid-row:2 / 4}
  .folio-home-workspace .desktop-content,.folio-home-workspace .desktop-content > .relative,.folio-home-workspace :global(.folio-home){display:contents}
  .folio-home-workspace .desktop-tabs{grid-column:2;grid-row:2}
  .folio-home-workspace :global(.library-home){grid-column:2;grid-row:3;min-height:0}
  .folio-home-workspace :global(.library-home::-webkit-scrollbar){width:.55rem;height:.3rem}
  .folio-home-workspace :global(.library-home::-webkit-scrollbar-track){background:transparent}
  .folio-home-workspace :global(.library-home::-webkit-scrollbar-thumb){background-color:rgb(var(--color-scrollbar-thumb));border:1px solid transparent;background-clip:padding-box;border-radius:999px}
  .folio-home-workspace :global(.library-home::-webkit-scrollbar-thumb:hover){background-color:rgb(var(--color-scrollbar-thumb-hover))}
  .folio-home-workspace :global(.library-home::-webkit-scrollbar-button){display:none}
  @supports not selector(::-webkit-scrollbar){
    .folio-home-workspace :global(.library-home){scrollbar-width:thin;scrollbar-color:rgb(var(--color-scrollbar-thumb)) transparent}
  }
  .folio-home-workspace :global(.resume-player){grid-column:1 / -1;grid-row:4}
  @media(max-width:850px){
    .folio-workspace .desktop-catalog{grid-column:1 / -1;left:0;right:auto;top:0;bottom:0;height:100%;box-shadow:16px 0 32px rgba(0,0,0,.12)}
  }
</style>
