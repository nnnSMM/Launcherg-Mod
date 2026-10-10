<script lang="ts">
  import { link } from "svelte-spa-router";
  import { tabs, selected } from "@/store/tabs";
  import ATab from "@/components/Tab/ATab.svelte";
  import ExtensionAccess from "@/components/UI/ExtensionAccess.svelte";
  export let hideChrome = false;
</script>
<div data-hide-chrome={hideChrome}>
  {#if !hideChrome}
    <a href="/" use:link aria-label="ホーム">ホーム</a><ExtensionAccess />
    {#each $tabs as tab}<ATab {tab} selected={$tabs[$selected]?.id === tab.id} />{/each}
  {/if}
  <slot />
</div>
