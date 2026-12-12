<script lang="ts">
  import { push } from "svelte-spa-router";

  const homePath = import.meta.env.BASE_URL === "./" ? "/demo" : "/";
</script>

<section
  class="flex h-full min-h-0 flex-col items-center justify-center gap-4 p-8 text-center text-text-primary"
  aria-labelledby="not-found-title"
>
  <span class="code" aria-hidden="true">404</span>
  <div>
    <h1 id="not-found-title" class="text-xl font-semibold">ページが見つかりません</h1>
    <p class="mt-2 text-body2 text-text-secondary">
      ホームからゲームを選び直してください。
    </p>
  </div>
  <button
    type="button"
    class="rounded-lg bg-accent-primary px-4 py-2 text-body2 font-medium text-white transition-colors hover:bg-accent-primary-hover focus-ring"
    on:click={() => push(homePath)}
  >
    ホームへ戻る
  </button>
</section>

<style>
  .code { color: rgb(var(--color-text-tertiary)); font-size: 40px; font-weight: 600; line-height: 1; }
</style>
