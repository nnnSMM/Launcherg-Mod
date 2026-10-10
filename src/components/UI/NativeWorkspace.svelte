<script lang="ts">
  import type { NativeLayout } from "@/lib/designPack";
  import type { ComponentType } from "svelte";
  import Sidebar from "@/components/Sidebar/Sidebar.svelte";
  import ATabList from "@/components/Tab/ATabList.svelte";
  import DesktopNavigation from "@/components/Sidebar/DesktopNavigation.svelte";
  import { showSidebar } from "@/store/showSidebar";
  export let layout: NativeLayout;
  export let component: ComponentType;
  export let viewProps: Record<string, unknown> = {};
  const closeCatalog = () => showSidebar.set(false);
</script>

<!-- The original desktop arrangements, inside the host-owned native boundary. -->
<div class="desktop-layout grid w-full h-full bg-transparent" class:atelier-layout={layout === "atelier"} class:orbit-layout={layout === "orbit"} class:index-layout={layout === "index"} class:grid-cols-[min-content_1fr]={layout === "glass" || layout === "gallery"}>
  {#if layout === "atelier"}
    <div class="atelier-commandbar"><DesktopNavigation /><DesktopNavigation tools /></div>
  {:else if layout === "orbit"}
    <div class="orbit-rail"><DesktopNavigation compact /><DesktopNavigation tools compact /></div>
  {:else if layout === "index"}
    <div class="index-dock"><DesktopNavigation compact /><DesktopNavigation tools compact /></div>
  {/if}
  <div class="desktop-catalog h-full min-h-0">
    {#if layout === "index" && $showSidebar}
      <button type="button" class="index-catalog-close" aria-label="目録を閉じる" on:click={closeCatalog}><span class="i-material-symbols-close-rounded" aria-hidden="true" /></button>
    {/if}
    <Sidebar redesigned catalogOnly={layout !== "glass" && layout !== "gallery"} rightAligned={layout === "atelier" || layout === "index"} />
  </div>
  <div class="desktop-content h-full min-w-0 min-h-0 flex flex-col overflow-hidden">
    <div class="desktop-tabs"><ATabList /></div>
    <div class="relative flex-1 min-h-0 min-w-0 w-full"><svelte:component this={component} {...viewProps} /></div>
  </div>
</div>
