<script lang="ts">
  import { push } from "svelte-spa-router";
  import { effectiveCustomDesign } from "@/store/customDesign";
  import { extensionNativeView } from "@/store/extensionView";
</script>
<button type="button" aria-label="AIデザイン・機能を作成・読み込み" title="AIデザイン・機能" on:click={() => push("/settings/design")}><span class="i-material-symbols:palette-outline" aria-hidden="true" /></button>
{#if $effectiveCustomDesign}<button type="button" on:click={() => { extensionNativeView.set(false); void push("/extensions/current"); }}>AI拡張</button>{/if}
<style>button{padding:4px 8px;min-height:32px;background:transparent;border:1px solid var(--color-border-primary);border-radius:6px;color:rgb(var(--color-text-secondary));font-size:11px;cursor:pointer}span{display:block;width:18px;height:18px}button:focus-visible{outline:2px solid rgb(var(--color-accent-accent));outline-offset:2px}</style>
