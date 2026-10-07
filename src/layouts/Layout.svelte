<script lang="ts">
  import Sidebar from "@/components/Sidebar/Sidebar.svelte";
  import ATabList from "@/components/Tab/ATabList.svelte";
  export let hideChrome = false;
</script>

<div class="grid w-full h-full bg-transparent" class:grid-cols-[min-content_1fr]={!hideChrome} class:grid-cols-1={hideChrome}>
  <div class="h-full min-h-0" class:hidden={hideChrome}><Sidebar /></div>
  <div
    class="h-full min-w-0 min-h-0 flex flex-col overflow-hidden"
  >
    <div class:hidden={hideChrome}><ATabList /></div>
    <div class="relative flex-1 min-h-0 min-w-0 w-full">
      <slot />
    </div>
  </div>
</div>
