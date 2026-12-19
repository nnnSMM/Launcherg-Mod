<script lang="ts">
  export let variant = "";
  export let heightClass = "";
</script>

<div class={heightClass} data-variant={variant}>
  <slot name="left" />
  <slot name="center" />
  <slot name="right" />
</div>
