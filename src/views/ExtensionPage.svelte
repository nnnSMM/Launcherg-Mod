<script lang="ts">
  import { effectiveCustomDesign } from "@/store/customDesign";
  import { extensionNativeView } from "@/store/extensionView";
  import { editExtension } from "@/lib/extensionNavigation";
</script>
<div class="extension-page"><h1>AI拡張</h1><p>{$effectiveCustomDesign?.extension ? "標準画面を表示しています。拡張へ戻るには下のボタンを使ってください。" : "拡張は停止中です。AIデザインから読み込んでください。"}</p>{#if $effectiveCustomDesign?.extension}<button on:click={() => extensionNativeView.set(false)}>拡張へ戻る</button>{/if}<button on:click={() => void editExtension()}>AIデザインを開く</button></div>
<style>.extension-page { padding:32px; color:rgb(var(--color-text-primary)); }h1{font-size:24px}p{margin:16px 0}button{padding:10px 16px;margin-right:8px;border:1px solid var(--color-border-primary);border-radius:6px;cursor:pointer}</style>
