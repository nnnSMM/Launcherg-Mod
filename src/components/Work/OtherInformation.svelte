<script lang="ts">
  import Modal from "@/components/UI/Modal.svelte";
  import OtherInfomationSection from "@/components/Work/OtherInfomationSection.svelte";
  import { commandGetGameCacheById } from "@/lib/command";
  import type { CollectionElement } from "@/lib/types";

  export let isOpen: boolean;
  export let element: CollectionElement;

  $: gameId = element.id;
</script>

<Modal
  {isOpen}
  on:close={() => (isOpen = false)}
  on:cancel={() => (isOpen = false)}
  title="その他の情報"
  autofocusCloseButton
  withFooter={false}
>
  <div class="work-metadata">
    <h3>{element.gamename}</h3>
    <OtherInfomationSection label="エロゲー批評空間 ID" value={element.id} />
    <OtherInfomationSection label="実行ファイルの場所" value={element.exePath} />
    <OtherInfomationSection
      label="ショートカットの場所"
      value={element.lnkPath}
    />
    <OtherInfomationSection label="アイコンの場所" value={element.icon} />
    {#await commandGetGameCacheById(gameId)}
      <OtherInfomationSection label="サムネイルURL" value={null} placeholder="読み込み中…" />
    {:then c}
      <OtherInfomationSection label="サムネイルURL" value={c?.thumbnailUrl} />
    {:catch}
      <OtherInfomationSection label="サムネイルURL" value={null} placeholder="取得できませんでした" />
    {/await}
  </div>
</Modal>

<style>
  h3 { font-size: 15px; font-weight: 650; overflow-wrap: anywhere; margin-bottom: 12px; }
</style>
