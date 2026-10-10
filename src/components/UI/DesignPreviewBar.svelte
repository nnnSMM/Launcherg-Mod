<script lang="ts">
  import { previewDesign, customDesign, previewReadiness } from "@/store/customDesign";
  import { showErrorToast } from "@/lib/toast";
  import { exitExtensionPreview } from "@/lib/extensionNavigation";
  function save() {
    try { customDesign.savePreview(); } catch { showErrorToast("デザインを保存できませんでした。プレビューを保持しています。"); }
  }
</script>

{#if $previewDesign}
  <aside class="design-preview-bar" aria-label="デザインのプレビュー">
    <span><strong>{$previewDesign.name}</strong>をプレビュー中。{$previewReadiness === "failed" ? "実行に失敗しました。編集に戻って修正できます。" : "各画面で確認できます。"}</span>
    <div><button disabled={$previewReadiness !== "ready"} title={$previewReadiness !== "ready" ? "拡張画面の起動を確認してから保存できます" : ""} on:click={save}>このデザインを保存</button><button on:click={() => void exitExtensionPreview()}>プレビューを終了して編集に戻る</button></div>
  </aside>
{/if}

<style>
  .design-preview-bar { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 10px 16px; background: #f2f4f8; color: #202636; border-block: 1px solid #c4c9d2; font: 12px/1.6 system-ui, sans-serif; position: relative; z-index: 100; }
  .design-preview-bar div { display: flex; flex-wrap: wrap; gap: 8px; }
  .design-preview-bar button { padding: 8px 12px; background: #202636; color: #fff; border: 1px solid #202636; border-radius: 4px; cursor: pointer; }
  .design-preview-bar button:last-child { background: #fff; color: #202636; }
  .design-preview-bar button:disabled { opacity: .5; cursor: not-allowed; }
  .design-preview-bar button:focus-visible { outline: 2px solid #245cd9; outline-offset: 2px; }
</style>
