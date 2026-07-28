<script lang="ts">
  import { onMount } from "svelte";
  import { reportError } from "@/lib/errors";

  export let error: unknown;
  export let scope: string;

  onMount(() => {
    reportError(scope, error);
  });

  const reload = () => {
    window.location.reload();
  };
</script>

<div
  class="fixed inset-0 z-[10000] flex items-center justify-center bg-bg-primary p-6 text-text-primary"
  role="alert"
>
  <div class="max-w-md text-center">
    <p class="mb-4">画面の読み込みに失敗しました。</p>
    <button
      class="rounded bg-accent px-4 py-2 text-white"
      type="button"
      on:click={reload}
    >
      再読み込み
    </button>
  </div>
</div>
