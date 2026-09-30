<script lang="ts">
  import Skeleton from "@/components/UI/Skeleton.svelte";
</script>

<div
  class="absolute inset-0 overflow-hidden p-6 sm:p-8"
  role="status"
  aria-label="画面を読み込み中"
>
  <div class="mx-auto max-w-[1440px] space-y-6">
    <Skeleton width="12rem" height="2rem" />
    <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {#each Array(6) as _}
        <div class="rounded-lg border border-border-primary bg-bg-secondary/60 p-5">
          <Skeleton width="42%" height="1.25rem" />
          <Skeleton width="100%" height="0.85rem" className="mt-4" />
          <Skeleton width="72%" height="0.85rem" className="mt-2" />
        </div>
      {/each}
    </div>
  </div>
</div>
