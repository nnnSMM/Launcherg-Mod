<script lang="ts">
  import { onDestroy } from "svelte";
  import { location } from "svelte-spa-router";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import { workHero } from "./workHero";
  import { initialDetailPage, pageTabs } from "./detailPages";

  // The router doesn't pass matched params until the view module has loaded.
  export let params: { id: string } | undefined = undefined;
  export let onSkip: (() => void) | undefined = undefined;
  let slow = false;
  if (onSkip) {
    const timer = setTimeout(() => { slow = true; }, 3000);
    onDestroy(() => clearTimeout(timer));
  }

  $: id = Number(params?.id ?? $location.split("/")[2]);
  $: game = $sidebarCollectionElements.find(item => item.id === id);
  $: missing = !!game && !game.thumbnail?.trim();
  $: hero = workHero(game);
  const page = initialDetailPage();
</script>

<div class="absolute inset-0 overflow-hidden pointer-events-none" role="status" aria-label="ゲーム画面を読み込み中">
  <div class="session-work" aria-hidden="true">
    <div class="session-work-hero"
      class:cover-missing={missing}
      class:cover-framed={!missing && hero.framed}
      class:cover-wide={!missing && !hero.framed}
      style:--cover-ratio={hero.ratio} style:--cover-limit={hero.limit}>
      <div class="work-hero-content">
        <div class="work-hero-cover-row"></div>
        <div class="work-hero-heading">
          {#if game}
            <h1 class="{hero.titleSize} font-bold max-w-4xl">{game.gamename}</h1>
            <p class="session-work-brand">{game.brandname}</p>
          {:else}
            <h1 class="w-full"><Skeleton width="min(64%, 24rem)" height="0.85em" /></h1>
            <p class="w-full"><Skeleton width="min(32%, 8rem)" height="0.75em" /></p>
          {/if}
        </div>
      </div>
    </div>

    <div class="work-information border-t border-border-primary p-4 sm:p-6 lg:p-8">
      <div class="max-w-[1440px] mx-auto">
        <div class="work-actions flex items-center gap-2">
          <div class="play"></div>
          <div class="work-tools flex items-center gap-2 mr-1 lg:mr-2">
            <Skeleton width="24px" height="24px" className="mx-1.5" />
            <Skeleton width="22px" height="22px" className="rounded-full mx-1.75" />
          </div>
        </div>
        <div aria-label="作品情報">
          <div class="work-metrics flex items-center gap-6">
            {#each Array(3) as _}
              <div class="work-metric flex items-center gap-2">
                <span class="w-6 h-6"></span>
                <div>
                  <Skeleton width="52px" height="9px" />
                  <Skeleton width="60px" height="13px" className="mt-2" />
                </div>
              </div>
            {/each}
          </div>
        </div>
        <div class="pending-tabs border-b border-border-primary">
          {#each pageTabs as tab}
            <span class="flex items-center h-11 border-b-2 border-transparent font-medium" class:current={page === tab.id}>{tab.label}</span>
          {/each}
        </div>
        {#if page === "overview"}
          <div class="details grid lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.48fr)] mt-6">
            <div class="pt-2">
              <Skeleton width="7rem" height="18px" className="mb-8" />
              {#each [91, 84, 96, 62] as width}
                <Skeleton width={width + "%"} height="12px" className="mb-4" />
              {/each}
            </div>
            <div class="rounded-[10px] border border-border-primary">
              {#each Array(4) as _}
                <div class="flex justify-between items-center h-13 px-5">
                  <Skeleton width="26%" height="11px" /><Skeleton width="33%" height="13px" />
                </div>
              {/each}
            </div>
          </div>
        {:else}
          <div class="mt-6">
            <div class="flex flex-wrap items-center justify-between min-h-[34px] gap-3">
              <Skeleton width={page === "screenshots" ? "11rem" : "6rem"} height="18px" />
              {#if page !== "record"}<Skeleton width={page === "screenshots" ? "14rem" : "7rem"} height="34px" className="ml-auto" />{/if}
            </div>
            {#if page === "record"}
              <div class="record-totals grid grid-cols-4 mt-4 py-5 gap-y-5 border border-border-primary rounded-[10px]">
                {#each Array(4) as _}
                  <div class="px-5">
                    <Skeleton width="48%" height="12px" />
                    <Skeleton width="72%" height="19px" className="mt-3" />
                  </div>
                {/each}
              </div>
              <Skeleton width="11rem" height="24px" className="mt-8" />
              <Skeleton height="13rem" className="mt-5" />
            {:else}
              <Skeleton height="184px" className="mt-4" />
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </div>
  {#if slow && onSkip}
    <button type="button" on:click={onSkip}
      class="pointer-events-auto absolute top-12 left-1/2 -translate-x-1/2 rounded-lg border border-border-primary bg-bg-primary px-4 py-2 text-body2 font-medium shadow-sm hover:bg-bg-secondary">
      表紙を待たずに開く
    </button>
  {/if}
</div>

<style>
  .pending-tabs { --highlight: transparent; }
  .session-work-hero { background: linear-gradient(rgb(var(--color-bg-secondary)), rgb(var(--color-bg-primary))); }
  .work-hero-cover-row {
    background: var(--skeleton-fill);
    aspect-ratio: var(--cover-ratio);
    border-radius: 8px;
  }
  .cover-missing .work-hero-cover-row { aspect-ratio: 16 / 9; }
  h1.w-full, p.w-full { display: flex; align-items: center; min-height: 1lh; }
  .play { width: var(--pending-play-width, 172px); height: 36px; background: var(--skeleton-fill); border-radius: 7px; }
  .work-metric { height: 50px; padding-inline: 10px; }
  .work-metric > span { background: var(--skeleton-fill); border-radius: 50%; }
  .details { gap: clamp(22px, 3vw, 54px); }
</style>
