<script lang="ts">
  import type { ComponentType } from "svelte";
  import { link, location } from "svelte-spa-router";
  import { openStatsTab, openSettingsTab, openShortcutSettingsTab, openDesignSettingsTab } from "@/store/tabs";
  import { showSidebar } from "@/store/showSidebar";
  import { handleMarkdownClick } from "@/lib/utils";
  import Sidebar from "@/components/Sidebar/Sidebar.svelte";
  import ATabList from "@/components/Tab/ATabList.svelte";
  export let component: ComponentType;
  export let viewProps: Record<string, unknown> = {};
  export let viewName = "";
  const home = __PUBLIC_DEMO_BUILD__ ? "/demo" : "/";
</script>

<div class="pulse-workspace" class:pulse-home={viewName === "library"}>
  <div class="pulse-tabs"><ATabList /></div>
  <main class="pulse-page"><svelte:component this={component} {...viewProps} /></main>
  <nav class="pulse-navigation" aria-label="メインナビゲーション">
    <a href={home} use:link aria-current={$location === home ? "page" : undefined}><span class="i-material-symbols-grid-view-rounded" aria-hidden="true" />ライブラリ</a>
    <button type="button" aria-current={$location === "/stats" ? "page" : undefined} on:click={openStatsTab}><span class="i-material-symbols-calendar-month-rounded" aria-hidden="true" />プレイ記録</button>
    <button type="button" aria-label="プレイ状態一括編集" aria-current={$location === "/settings/play-status" ? "page" : undefined} on:click={openSettingsTab}><span class="i-material-symbols-checklist-rounded" aria-hidden="true" />状態編集</button>
    <div class="pulse-navigation-tools">
      <button type="button" aria-current={$location === "/settings/shortcut" ? "page" : undefined} on:click={openShortcutSettingsTab}><span class="i-material-symbols-keyboard-outline-rounded" aria-hidden="true" />キー設定</button>
      <button type="button" aria-current={$location === "/settings/design" ? "page" : undefined} on:click={() => void openDesignSettingsTab()}><span class="i-material-symbols-palette-outline" aria-hidden="true" />AIデザイン</button>
      <a href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md" on:click={handleMarkdownClick} target="_blank" rel="noopener noreferrer"><span class="i-material-symbols-help-outline-rounded" aria-hidden="true" />使い方</a>
    </div>
  </nav>
  {#if $showSidebar}
    <aside class="pulse-catalog" aria-label="作品目録">
      <header><h2>作品目録</h2><button type="button" aria-label="目録を閉じる" on:click={() => showSidebar.set(false)}><span class="i-material-symbols-close-rounded" aria-hidden="true" /></button></header>
      <div class="pulse-catalog-content"><Sidebar redesigned catalogOnly /></div>
    </aside>
  {/if}
</div>

<style>
  .pulse-workspace{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 146px;grid-template-rows:auto minmax(0,1fr);height:100%;min-height:0;min-width:0}
  .pulse-tabs{grid-column:1 / -1;min-width:0}
  .pulse-page{position:relative;grid-column:1;grid-row:2;min-height:0;min-width:0;overflow:hidden}
  .pulse-navigation{grid-column:2;grid-row:2;min-height:0;overflow:auto;display:flex;flex-direction:column}
  .pulse-navigation-tools{margin-top:auto}
  .pulse-catalog{position:absolute;left:0;top:0;bottom:0;width:min(400px,calc(100% - 24px));z-index:60;display:grid;grid-template-rows:auto minmax(0,1fr)}
  .pulse-catalog-content{min-height:0;overflow:hidden}
  .pulse-home{grid-template-rows:auto minmax(0,1fr) auto}
  .pulse-home .pulse-page,.pulse-home :global(.pulse-library){display:contents}
  .pulse-home :global(.pulse-library-scroll){grid-column:1;grid-row:2}
  .pulse-home :global(.pulse-resume){grid-column:1 / -1;grid-row:3}
  @media(max-width:760px){.pulse-workspace{grid-template-columns:minmax(0,1fr) 64px}}
</style>
