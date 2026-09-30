<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import OtherInfomationSection from "@/components/Work/OtherInfomationSection.svelte";
  import {
    commandDeleteCollectionElement,
    commandGetGameCacheById,
  } from "@/lib/command";
  import type { CollectionElement } from "@/lib/types";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { deleteTab, tabs, selected } from "@/store/tabs";

  export let isOpen: boolean;
  export let element: CollectionElement;

  $: gameCache = commandGetGameCacheById(element.id);
</script>

<Modal
  {isOpen}
  on:close={() => (isOpen = false)}
  on:cancel={() => (isOpen = false)}
  title="その他の情報"
  autofocusCloseButton
  withFooter={false}
>
  <div class="space-y-4">
    <OtherInfomationSection label="エロゲー批評空間 ID" value={element.id} />
    <OtherInfomationSection label="実行ファイルの場所" value={element.exePath} />
    <OtherInfomationSection
      label="ショートカットの場所"
      value={element.lnkPath}
    />
    <OtherInfomationSection label="アイコンの場所" value={element.icon} />
    {#await gameCache then c}
      <OtherInfomationSection label="サムネイルURL" value={c?.thumbnailUrl} />
    {/await}
  </div>
</Modal>
