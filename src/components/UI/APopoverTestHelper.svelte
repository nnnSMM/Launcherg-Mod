<script lang="ts">
  import APopover from "./APopover.svelte";
  export let placement: "auto" | "more-space" = "auto";
</script>

<APopover {placement}>
  <button slot="button" id="trigger-btn">Open Popover</button>
  <div id="popover-content">Content</div>
</APopover>
