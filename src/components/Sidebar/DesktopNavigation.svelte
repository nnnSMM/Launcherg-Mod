<script lang="ts">
  import { link, location } from "svelte-spa-router";
  import { openStatsTab, openSettingsTab, openShortcutSettingsTab } from "@/store/tabs";
  import { handleMarkdownClick } from "@/lib/utils";

  export let tools = false;
  export let compact = false;
  export let includeShortcuts = false;
  export let helpOnly = false;
  const homePath = __PUBLIC_DEMO_BUILD__ ? "/demo" : "/";
</script>

{#if tools}
  <nav class="library-tools" aria-label="ツール">
    {#if !helpOnly}
    <button type="button" aria-label="ショートカット設定" class:nav-current={$location === "/settings/shortcut"} aria-current={$location === "/settings/shortcut" ? "page" : undefined} on:click={openShortcutSettingsTab}>
      <span class="i-material-symbols-keyboard-outline h-4 w-4" aria-hidden="true" />
      {compact ? "キー設定" : "ショートカット設定"}
    </button>
    {/if}
    <a href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md" on:click={handleMarkdownClick} target="_blank" rel="noopener noreferrer">
      <span class="i-material-symbols-help-outline-rounded h-4 w-4" aria-hidden="true" />
      使い方
    </a>
  </nav>
{:else}
  <nav class="library-navigation" aria-label="メインナビゲーション">
    <a href={homePath} use:link aria-label="ゲームライブラリ" class:nav-current={$location === homePath} aria-current={$location === homePath ? "page" : undefined}>
      <span class="i-material-symbols-home-rounded h-5 w-5" aria-hidden="true" />
      {compact ? "ホーム" : "ゲームライブラリ"}
    </a>
    <button type="button" class:nav-current={$location === "/stats"} aria-current={$location === "/stats" ? "page" : undefined} on:click={openStatsTab}>
      <span class="i-material-symbols-bar-chart-rounded h-5 w-5" aria-hidden="true" />
      プレイ記録
    </button>
    <button type="button" class:nav-current={$location === "/settings/play-status"} aria-current={$location === "/settings/play-status" ? "page" : undefined} aria-label="プレイ状態一括編集" on:click={openSettingsTab}>
      <span class="i-material-symbols-checklist h-5 w-5" aria-hidden="true" />
      {compact ? "状態編集" : "プレイ状態の一括編集"}
    </button>
    {#if includeShortcuts}
    <button type="button" aria-label="ショートカット設定" class:nav-current={$location === "/settings/shortcut"} aria-current={$location === "/settings/shortcut" ? "page" : undefined} on:click={openShortcutSettingsTab}>
      <span class="i-material-symbols-keyboard-outline h-4 w-4" aria-hidden="true" />
      {compact ? "キー設定" : "ショートカット設定"}
    </button>
    {/if}
  </nav>
{/if}
