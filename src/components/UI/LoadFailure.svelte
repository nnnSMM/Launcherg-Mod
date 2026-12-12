<script lang="ts">
  import { onMount } from "svelte";
  import { reportError } from "@/lib/errors";

  export let error: unknown;
  export let scope: string;
  export let reportOnMount = true;
  export let reload: () => void = () => window.location.reload();

  onMount(() => {
    if (reportOnMount) {
      reportError(scope, error);
    }
  });
</script>

<div
  class="fixed inset-0 z-[10000] flex items-center justify-center bg-bg-primary p-6 text-text-primary"
  role="alert"
>
  <div class="max-w-md text-center">
    <p class="mb-5 text-xl font-semibold">画面の読み込みに失敗しました。</p>
    <button
      class="rounded-lg bg-accent-primary px-4 py-2 text-white hover:bg-accent-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary"
      type="button"
      on:click={reload}
    >
      再読み込み
    </button>
  </div>
</div>
