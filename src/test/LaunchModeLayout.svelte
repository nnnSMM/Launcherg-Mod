<script lang="ts">
  export let hideChrome = false;
  export let heightClass = "";
  export let showNavigation = true;
</script>

<div class={heightClass} data-hide-chrome={hideChrome} data-show-navigation={showNavigation}><slot /></div>
