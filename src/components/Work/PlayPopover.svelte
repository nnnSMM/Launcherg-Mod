<script lang="ts">
  import OptionButton from "@/components/UI/OptionButton.svelte";
  import { createEventDispatcher } from "svelte";

  const dispatcher = createEventDispatcher<{
    playAdmin: {};
    play: {};
    close: {};
  }>();
</script>

<div class="p-1.5" role="group" aria-label="起動方法">
  <OptionButton
    text="現在のユーザーで起動"
    icon="i-material-symbols-person-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("play");
    }}
  />
  <OptionButton
    text="管理者権限で起動"
    icon="i-material-symbols-admin-panel-settings-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("playAdmin");
    }}
  />
</div>
