<script lang="ts">
  export let hideChrome = false;
  export let heightClass = "";
</script>

<div class={heightClass} data-hide-chrome={hideChrome}><slot /></div>
