<script lang="ts">
  import Skeleton from "@/components/UI/Skeleton.svelte";

  const detailRows = Array(5);
  const tabItems = Array(4);
</script>

<div
  class="absolute inset-0 overflow-x-hidden overflow-y-auto"
  role="status"
  aria-label="ゲーム画面を読み込み中"
>
  <div class="relative min-h-full w-full">
    <section class="relative min-h-[60vh] min-h-[300px] w-full">
      <div class="absolute inset-x-0 bottom-0 px-6 pb-24 sm:px-12">
        <Skeleton width="8rem" height="1.25rem" className="mb-4" />
        <Skeleton width="min(70vw, 32rem)" height="2.75rem" />
      </div>

      <div class="absolute right-12 top-12 hidden w-[min(38vw,420px)] lg:block">
        <div
          class="aspect-[4/3] overflow-hidden rounded-lg border border-border-primary bg-bg-secondary/50 shadow-2xl"
        >
          <Skeleton width="100%" height="100%" />
        </div>
      </div>
    </section>

    <section
      class="relative z-20 -mt-16 border-t border-border-primary bg-bg-primary/28 p-4 shadow-2xl sm:p-6 lg:p-8"
    >
      <div class="mx-auto max-w-[1440px] space-y-8">
        <div class="space-y-8" aria-hidden="true">
          <div class="flex min-w-0 flex-wrap items-center gap-2 px-1 lg:px-2">
            <Skeleton width="6rem" height="2.25rem" />
            <Skeleton width="2.25rem" height="2.25rem" />
            <Skeleton width="2.25rem" height="2.25rem" />
          </div>

          <div class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-4 px-1 lg:px-2">
            {#each Array(3) as _}
              <div class="flex min-w-0 items-center gap-3">
                <Skeleton width="2rem" height="2rem" />
                <div class="w-24 min-w-0 space-y-2">
                  <Skeleton width="4rem" height="0.65rem" />
                  <Skeleton width="5rem" height="0.9rem" />
                </div>
              </div>
            {/each}
          </div>
        </div>

        <div
          class="grid grid-cols-4 border-b border-border-primary"
          aria-hidden="true"
        >
          {#each tabItems as _}
            <div class="inline-flex h-11 items-center justify-center border-b-2 border-transparent px-1">
              <Skeleton width="4.5rem" height="0.8rem" />
            </div>
          {/each}
        </div>

        <div
          class="overflow-hidden rounded-xl border border-black/10 bg-bg-primary/30 shadow-md dark:border-white/10"
          aria-hidden="true"
        >
          <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.48fr)]">
            <div class="min-w-0 space-y-6 p-5 lg:p-7">
              <Skeleton width="10rem" height="1.5rem" />
              <div class="flex flex-wrap gap-2">
                <Skeleton width="7rem" height="1.75rem" />
                <Skeleton width="8rem" height="1.75rem" />
                <Skeleton width="6rem" height="1.75rem" />
              </div>
              <div class="space-y-3 pt-2">
                <Skeleton width="100%" height="0.9rem" />
                <Skeleton width="94%" height="0.9rem" />
                <Skeleton width="82%" height="0.9rem" />
                <Skeleton width="68%" height="0.9rem" />
              </div>
            </div>

            <div class="divide-y divide-black/10 dark:divide-white/10">
              {#each detailRows as _}
                <div class="flex items-center justify-between gap-4 px-5 py-3.5">
                  <div class="flex items-center gap-2">
                    <Skeleton width="1rem" height="1rem" />
                    <Skeleton width="5rem" height="0.7rem" />
                  </div>
                  <Skeleton width="6rem" height="0.9rem" />
                </div>
              {/each}
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</div>
