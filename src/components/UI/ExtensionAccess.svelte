<script lang="ts">
  import { location } from "svelte-spa-router";
  import { editExtension } from "@/lib/extensionNavigation";
</script>
<button data-titlebar-action type="button" aria-label="デザインを変更" title="デザインを変更" aria-current={$location === "/settings/design" ? "page" : undefined} on:click={() => void editExtension()}><span class="i-material-symbols:palette-outline" aria-hidden="true" /></button>
<style>button{padding:4px 8px;min-height:32px;background:transparent;border:1px solid var(--color-border-primary);border-radius:6px;color:rgb(var(--color-text-secondary));font-size:11px;cursor:pointer}span{display:block;width:18px;height:18px}button[aria-current="page"]{color:rgb(var(--color-accent-accent));background:rgb(var(--color-bg-tertiary))}button:focus-visible{outline:2px solid rgb(var(--color-accent-accent));outline-offset:2px}</style>
