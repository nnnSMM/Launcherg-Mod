<script lang="ts">
  import { sharpCover } from "@/lib/sharpCover";
  import type { CollectionElement } from "@/lib/types";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { createEventDispatcher } from "svelte";
  import { trackingState } from "@/store/trackingState";

  export let collectionElement: CollectionElement;
  export let isLaunching = false;

  const dispatch = createEventDispatcher<{
    play: { id: number };
  }>();

  $: src = `${convertFileSrc(collectionElement.thumbnail)}?v=${
    collectionElement.updatedAt
  }`;
  $: session = $trackingState?.sessions.find((entry) => entry.gameId === collectionElement.id);
  $: isInstalled = !!(collectionElement.exePath || collectionElement.lnkPath);
</script>

<div class="game-card group w-full h-full relative">
  <a
    href={workPath(collectionElement.id, collectionElement.gamename)}
    use:link
    class="game-card-link block w-full h-full relative overflow-hidden rounded-md shadow-lg transition-all duration-300 group-hover:shadow-xl group-hover:-translate-y-1 group-focus-within:shadow-xl group-focus-within:-translate-y-1"
  >
    <div class="game-card-image w-full h-full bg-bg-secondary">
      {#if collectionElement.thumbnail}
        <img use:sharpCover={collectionElement}
          {src}
          alt={collectionElement.gamename}
          class="game-card-art w-full h-full object-cover transition-transform duration-500 group-hover:scale-110 group-focus-within:scale-110"
          loading="lazy"
          on:error={(e) => {
            const img = e.currentTarget;
            if (img instanceof HTMLImageElement) {
              img.src = "/images/dummy_thumbnail.svg";
            }
          }}
        />
      {:else}
        <div class="w-full h-full flex items-center justify-center bg-bg-secondary">
          <img
            src="/images/dummy_thumbnail.svg"
            alt=""
            class="w-full h-full object-cover opacity-50"
          />
        </div>
      {/if}
    </div>

    <div
      class="game-card-shade absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-300"
    />

    <div
      class="game-card-caption absolute bottom-0 left-0 right-0 p-4 translate-y-full group-hover:translate-y-0 group-focus-within:translate-y-0 transition-transform duration-300 flex flex-col gap-1"
    >
      <div class="game-card-title text-white font-bold text-sm line-clamp-2 drop-shadow-md">
        {collectionElement.gamename}
      </div>
      <div class="game-card-brand hidden">{collectionElement.brandname}</div>

      {#if collectionElement.lastPlayAt || collectionElement.totalPlayTimeSeconds > 0}
        <div
          class="game-card-meta flex flex-col gap-0.5 text-xs text-gray-300 font-medium drop-shadow-md opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-300 delay-100"
        >
          {#if collectionElement.lastPlayAt}
            <div>最終プレイ: {formatLastPlayed(collectionElement.lastPlayAt)}</div>
          {/if}
          {#if collectionElement.totalPlayTimeSeconds > 0}
            <div>
              プレイ時間: {formatPlayTime(collectionElement.totalPlayTimeSeconds)}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    {#if session?.phase === "tracking"}
      <div class="absolute top-2 right-2 rounded bg-black/75 px-2 py-1 text-xs text-white">
        {session.isPaused ? "一時停止中" : "起動中"}
      </div>
    {:else if collectionElement.playStatus === 2}
      <div
        class="absolute top-2 right-2 px-2 py-1 rounded bg-accent-success/90 text-white text-xs font-bold opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
      >
        クリア済み
      </div>
    {/if}
  </a>

  {#if isInstalled}
    <div class="game-card-launch pointer-events-none absolute inset-0 z-20 grid place-items-center">
      <button
        type="button"
        disabled={isLaunching}
        aria-label={isLaunching
          ? `${collectionElement.gamename}を起動中`
          : session?.phase === "tracking"
            ? `${collectionElement.gamename}を前面に表示`
            : `${collectionElement.gamename}を起動`}
        class="pointer-events-none grid h-12 w-12 place-items-center rounded-full border border-white/30 bg-black/70 color-text-white opacity-0 shadow-xl backdrop-blur-sm transition-all duration-200 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 hover:scale-110 hover:bg-accent-accent focus-visible:pointer-events-auto focus-visible:opacity-100 focus-ring disabled:cursor-wait disabled:hover:scale-100"
        on:click|stopPropagation={() =>
          dispatch("play", { id: collectionElement.id })}
      >
        <div
          class={isLaunching
            ? "i-material-symbols-progress-activity h-7 w-7 animate-spin"
            : "i-material-symbols-play-arrow-rounded h-7 w-7"}
        />
      </button>
    </div>
  {/if}
</div>
