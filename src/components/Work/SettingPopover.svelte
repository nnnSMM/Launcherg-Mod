<script lang="ts">
  import OptionButton from "@/components/UI/OptionButton.svelte";
  import { createEventDispatcher } from "svelte";

  export let canOpenFolder = true;

  const dispatcher = createEventDispatcher<{
    selectChange: {};
    selectDelete: {};
    selectOpen: {};
    selectOtherInfomation: {};
    selectShortcut: {};
    close: {};
  }>();
</script>

<div class="p-1.5" role="group" aria-label="その他の操作">
  <OptionButton
    text="ショートカットに設定"
    icon="i-material-symbols-keyboard-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectShortcut");
    }}
  />
  {#if canOpenFolder}
    <OptionButton
      text="ゲームのフォルダーを開く"
      icon="i-material-symbols-folder-open-outline-rounded"
      on:click={() => {
        dispatcher("close");
        dispatcher("selectOpen");
      }}
    />
  {/if}
  <OptionButton
    text="ゲーム・起動先を変更"
    icon="i-material-symbols-edit-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectChange");
    }}
  />
  <OptionButton
    text="その他の情報"
    icon="i-material-symbols-info-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectOtherInfomation");
    }}
  />
  <OptionButton
    text="ライブラリから削除"
    icon="i-material-symbols-delete-outline-rounded"
    withBorderTop
    destructive
    on:click={() => {
      dispatcher("close");
      dispatcher("selectDelete");
    }}
  />
</div>
