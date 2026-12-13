<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { link, location } from "svelte-spa-router";
  import { openStatsTab, openSettingsTab, openShortcutSettingsTab } from "@/store/tabs";
  import { handleMarkdownClick } from "@/lib/utils";

  export let tools = false;
  export let compact = false;
  export let iconsOnly = false;
  export let includeShortcuts = false;
  export let helpOnly = false;
  $: tooltip = iconsOnly ? { "data-tippy-placement": "right", "data-tippy-theme": "titlebar" } : {};
  const homePath = __PUBLIC_DEMO_BUILD__ ? "/demo" : "/";
</script>

{#if tools}
  <nav class="library-tools" aria-label="ツール">
    {#if !helpOnly}
    <button type="button" aria-label="ショートカット設定" {...tooltip} title={iconsOnly ? "ショートカット設定" : undefined} class:nav-current={$location === "/settings/shortcut"} aria-current={$location === "/settings/shortcut" ? "page" : undefined} on:click={openShortcutSettingsTab}>
      <span><LibraryIcon name="keyboard" size={20} /></span>
      {#if !iconsOnly}{compact ? "キー設定" : "ショートカット設定"}{/if}
    </button>
    {/if}
    <a aria-label="使い方" {...tooltip} title={iconsOnly ? "使い方" : undefined} href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md" on:click={handleMarkdownClick} target="_blank" rel="noopener noreferrer">
      <span><LibraryIcon name="help" size={20} /></span>
      {#if !iconsOnly}使い方{#if !compact}<span class="external"><LibraryIcon name="external" size={16} /></span>{/if}{/if}
    </a>
  </nav>
{:else}
  <nav class="library-navigation" aria-label="メインナビゲーション">
    <a href={homePath} use:link aria-label="ゲームライブラリ" {...tooltip} title={iconsOnly ? "ゲームライブラリ" : undefined} class:nav-current={$location === homePath} aria-current={$location === homePath ? "page" : undefined}>
      <LibraryIcon name="library" size={20} filled={$location === homePath} />
      {#if !iconsOnly}{compact ? "ホーム" : "ゲームライブラリ"}{/if}
    </a>
    <button type="button" aria-label="プレイ記録" {...tooltip} title={iconsOnly ? "プレイ記録" : undefined} class:nav-current={$location === "/stats"} aria-current={$location === "/stats" ? "page" : undefined} on:click={openStatsTab}>
      <LibraryIcon name="history" size={20} />
      {#if !iconsOnly}プレイ記録{/if}
    </button>
    <button type="button" class:nav-current={$location === "/settings/play-status"} aria-current={$location === "/settings/play-status" ? "page" : undefined} aria-label="プレイ状態一括編集" {...tooltip} title={iconsOnly ? "プレイ状態の一括編集" : undefined} on:click={openSettingsTab}>
      <LibraryIcon name="edit" size={20} />
      {#if !iconsOnly}{compact ? "状態編集" : "プレイ状態の一括編集"}{/if}
    </button>
    {#if includeShortcuts}
    <button type="button" aria-label="ショートカット設定" {...tooltip} title={iconsOnly ? "ショートカット設定" : undefined} class:nav-current={$location === "/settings/shortcut"} aria-current={$location === "/settings/shortcut" ? "page" : undefined} on:click={openShortcutSettingsTab}>
      <span><LibraryIcon name="keyboard" size={20} /></span>
      {#if !iconsOnly}{compact ? "キー設定" : "ショートカット設定"}{/if}
    </button>
    {/if}
  </nav>
{/if}
