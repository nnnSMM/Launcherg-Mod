<script lang="ts">
  export let hideChrome = false;
  export let heightClass = "";
  export let showNavigation = true;
  export let design: unknown = null;
  $: designName = (design as {name?:string} | null)?.name;
</script>

<div class={heightClass} data-hide-chrome={hideChrome} data-show-navigation={showNavigation} data-design={!!design} data-design-name={designName}><slot /></div>
