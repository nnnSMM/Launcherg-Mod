<script lang="ts">
  export let label = "画面を読み込み中";
</script>

<div class="absolute inset-x-0 top-0 z-50 h-0.5 overflow-hidden pointer-events-none" role="status" aria-label={label}>
  <div class="progress"></div>
</div>

<style>
  .progress {
    width: 36%;
    height: 100%;
    background: var(--highlight, rgb(var(--color-accent-primary)));
  }
  @media (prefers-reduced-motion: no-preference) {
    .progress { animation: loading 1.3s ease-in-out .12s infinite both; }
  }
  @keyframes loading {
    from { transform: translateX(-100%); }
    to { transform: translateX(280%); }
  }
</style>
