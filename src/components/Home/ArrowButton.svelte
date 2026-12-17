<script lang="ts">
  export let back: boolean = false;
  export let disabled: boolean = false;
</script>

<div class:rotate-180={back} class:opacity-30={disabled}>
  <button
    type="button"
    aria-label={back ? "前のゲーム" : "次のゲーム"}
    title={back ? "前のゲーム" : "次のゲーム"}
    class="bg-transparent transition-all rounded-full p-2"
    on:click|stopPropagation
    {disabled}
  >
    <div
      class="i-material-symbols-arrow-forward-ios-rounded w-5 h-5 color-text-primary"
    />
  </button>
</div>
