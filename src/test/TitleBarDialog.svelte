<script lang="ts">
  export let isOpen = false;
</script>

{#if isOpen}
  <button type="button" data-test-dialog on:click={() => isOpen = false}>閉じる</button>
{/if}
