<script lang="ts">
  import { link, location } from "svelte-spa-router";
  import { openStatsTab, openSettingsTab, openShortcutSettingsTab } from "@/store/tabs";
  import { handleMarkdownClick } from "@/lib/utils";

  export let tools = false;
  export let compact = false;
  export let iconOnly = false;
  const homePath = __PUBLIC_DEMO_BUILD__ ? "/demo" : "/";
</script>

{#if tools}
  <nav class="library-tools" aria-label="ツール">
    <button type="button" aria-label="ショートカット設定" title="ショートカット設定" class:nav-current={$location === "/settings/shortcut"} aria-current={$location === "/settings/shortcut" ? "page" : undefined} on:click={openShortcutSettingsTab}>
      <span class="i-material-symbols-keyboard-outline h-4 w-4" aria-hidden="true" />
      {#if !iconOnly}{compact ? "キー設定" : "ショートカット設定"}{/if}
    </button>
    <a aria-label="使い方" title="使い方" href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md" on:click={handleMarkdownClick} target="_blank" rel="noopener noreferrer">
      <span class="i-material-symbols-help-outline-rounded h-4 w-4" aria-hidden="true" />
      {#if !iconOnly}使い方{/if}
    </a>
  </nav>
{:else}
  <nav class="library-navigation" aria-label="メインナビゲーション">
    <a href={homePath} use:link aria-label="ゲームライブラリ" title="ゲームライブラリ" class:nav-current={$location === homePath} aria-current={$location === homePath ? "page" : undefined}>
      <span class="i-material-symbols-home-rounded h-5 w-5" aria-hidden="true" />
      {#if !iconOnly}{compact ? "ホーム" : "ゲームライブラリ"}{/if}
    </a>
    <button type="button" aria-label="プレイ記録" title="プレイ記録" class:nav-current={$location === "/stats"} aria-current={$location === "/stats" ? "page" : undefined} on:click={openStatsTab}>
      <span class="i-material-symbols-bar-chart-rounded h-5 w-5" aria-hidden="true" />
      {#if !iconOnly}プレイ記録{/if}
    </button>
    <button type="button" class:nav-current={$location === "/settings/play-status"} aria-current={$location === "/settings/play-status" ? "page" : undefined} aria-label="プレイ状態一括編集" title="プレイ状態一括編集" on:click={openSettingsTab}>
      <span class="i-material-symbols-checklist h-5 w-5" aria-hidden="true" />
      {#if !iconOnly}{compact ? "状態編集" : "プレイ状況を整理"}{/if}
    </button>
  </nav>
{/if}
