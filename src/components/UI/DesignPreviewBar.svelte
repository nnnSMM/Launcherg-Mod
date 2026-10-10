<script lang="ts">
  import { previewDesign, customDesign } from "@/store/customDesign";
  import { showErrorToast } from "@/lib/toast";
  function save() {
    try { customDesign.savePreview(); } catch { showErrorToast("デザインを保存できませんでした。プレビューを保持しています。"); }
  }
</script>

{#if $previewDesign}
  <aside class="design-preview-bar" aria-label="デザインのプレビュー">
    <span><strong>{$previewDesign.name}</strong>をプレビュー中。各画面で確認できます。</span>
    <div><button on:click={save}>このデザインを保存</button><button on:click={customDesign.cancelPreview}>プレビューを終了</button></div>
  </aside>
{/if}

<style>
  .design-preview-bar { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 10px 16px; background: #f2f4f8; color: #202636; border-block: 1px solid #c4c9d2; font: 12px/1.6 system-ui, sans-serif; position: relative; z-index: 100; }
  .design-preview-bar div { display: flex; flex-wrap: wrap; gap: 8px; }
  .design-preview-bar button { padding: 8px 12px; background: #202636; color: #fff; border: 1px solid #202636; border-radius: 4px; cursor: pointer; }
  .design-preview-bar button:last-child { background: #fff; color: #202636; }
  .design-preview-bar button:focus-visible { outline: 2px solid #245cd9; outline-offset: 2px; }
</style>
