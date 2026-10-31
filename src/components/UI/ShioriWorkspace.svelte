<script lang="ts">
  import { tick, type ComponentType } from "svelte";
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
  let catalogButton: HTMLButtonElement;
  let closeButton: HTMLButtonElement;
  let content: HTMLElement;
  let wasOpen = false;
  let returnFocus: HTMLElement | null = null;
  $: if ($showSidebar !== wasOpen) {
    wasOpen = $showSidebar;
    if ($showSidebar) {
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      returnFocus = focused instanceof HTMLElement ? focused : null;
    }
    void tick().then(() => { if ($showSidebar) closeButton?.focus(); else (returnFocus?.isConnected ? returnFocus : catalogButton)?.focus(); });
  }
  const close = () => showSidebar.set(false);
  const drawerKey = (event: KeyboardEvent) => {
    if (!$showSidebar) return;
    const externalOverlay = Array.from(document.querySelectorAll<HTMLElement>(".generated-import,.presentation-modal-panel,[role=dialog][aria-modal=true]"))
      .some(element => element.getClientRects().length > 0);
    if (externalOverlay) return;
    if (event.key === "Escape" && event.composedPath().some(element => element instanceof HTMLElement && element.classList.contains("glass-menu-surface"))) return;
    if (event.key === "Escape" && $showSidebar) { event.preventDefault(); close(); }
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || !$showSidebar) return;
    const drawer = closeButton.closest("aside");
    if (!drawer) return;
    const roots = [drawer, ...document.querySelectorAll<HTMLElement>(".glass-menu-surface")];
    const controls = roots.flatMap(root => Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex]')))
      .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest("[inert]"));
    if (!controls.length) return;
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const current = controls.findIndex(element => element === active);
    const next = current < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    event.preventDefault();
    controls[next].focus();
  };
</script>

<svelte:window on:keydown|capture={drawerKey} />
<div class="shiori-workspace" data-view={viewName}>
  <button class="shiori-skip" on:click={() => content.focus()}>本文へ移動</button>
  <div class="shiori-tabs"><ATabList /></div>
  <nav class="shiori-navigation" aria-label="メインナビゲーション">
    <div class="shiori-wordmark" aria-hidden="true"><span>栞</span><small>わたしの作品書庫</small></div>
    <a href={home} use:link aria-current={$location === home ? "page" : undefined}><span class="i-material-symbols-grid-view-rounded" aria-hidden="true" />作品棚</a>
    <button type="button" aria-current={$location === "/stats" ? "page" : undefined} on:click={openStatsTab}><span class="i-material-symbols-calendar-month-rounded" aria-hidden="true" />プレイ記録</button>
    <button type="button" aria-current={$location === "/settings/play-status" ? "page" : undefined} on:click={openSettingsTab}><span class="i-material-symbols-checklist-rounded" aria-hidden="true" />状態を整理</button>
    <button type="button" bind:this={catalogButton} aria-expanded={$showSidebar} on:click={() => showSidebar.update(open => !open)}><span class="i-material-symbols-menu-book-outline-rounded" aria-hidden="true" />作品目録</button>
    <div class="shiori-nav-tools">
      <button type="button" aria-current={$location === "/settings/shortcut" ? "page" : undefined} on:click={openShortcutSettingsTab}><span class="i-material-symbols-keyboard-outline-rounded" aria-hidden="true" />キー設定</button>
      <button type="button" aria-current={$location === "/settings/design" ? "page" : undefined} on:click={() => void openDesignSettingsTab()}><span class="i-material-symbols-palette-outline" aria-hidden="true" />デザイン</button>
      <a href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md" on:click={handleMarkdownClick} target="_blank" rel="noopener noreferrer"><span class="i-material-symbols-help-outline-rounded" aria-hidden="true" />使い方</a>
    </div>
  </nav>
  <main class="shiori-page" tabindex="-1" bind:this={content}><svelte:component this={component} {...viewProps} /></main>
  {#if $showSidebar}
    <button class="shiori-catalog-backdrop" tabindex="-1" aria-label="目録を閉じる" on:click={close} />
    <aside class="shiori-catalog" role="dialog" aria-modal="true" aria-label="作品目録">
      <header><div><small>作品名から移動</small><h2>作品目録</h2></div><button type="button" bind:this={closeButton} aria-label="目録を閉じる" on:click={close}>閉じる <span aria-hidden="true">×</span></button></header>
      <div class="shiori-catalog-content"><Sidebar redesigned catalogOnly /></div>
    </aside>
  {/if}
</div>

<style>
  .shiori-workspace{position:relative;display:grid;grid-template-columns:180px minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);height:100%;min-height:0;min-width:0}
  .shiori-tabs{grid-column:1/-1;min-width:0}
  .shiori-navigation{grid-row:2;display:flex;flex-direction:column;min-height:0;overflow:auto}
  .shiori-page{grid-column:2;grid-row:2;min-height:0;min-width:0;overflow:hidden}
  .shiori-nav-tools{margin-top:auto}
  .shiori-catalog-backdrop{position:absolute;inset:0;z-index:60;width:100%;height:100%;border:0;border-radius:0}
  .shiori-catalog{position:absolute;inset:0 auto 0 0;width:min(420px,calc(100% - 24px));z-index:61;display:grid;grid-template-rows:auto minmax(0,1fr)}
  .shiori-catalog-content{min-height:0;overflow:hidden}
  .shiori-catalog-content :global(.library-sidebar){width:100%!important}
  .shiori-catalog-content :global(.catalog-resize){display:none}
  .shiori-skip{position:absolute;left:12px;top:8px;z-index:62;transform:translateY(-180%)}
  .shiori-skip:focus{transform:translateY(0)}
  @media(max-width:760px){.shiori-workspace{grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr)}.shiori-navigation{grid-column:1;grid-row:2;display:flex;flex-direction:row;flex-wrap:wrap;overflow:visible}.shiori-page{grid-column:1;grid-row:3}.shiori-nav-tools{display:contents}.shiori-wordmark{display:none}}
</style>
