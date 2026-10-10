<script lang="ts">
  import { commandGetAppSetting } from "@/lib/command";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { push } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import VirtualScroller from "@/components/UI/VirtualScroller.svelte";
  import VirtualScrollerMasonry from "@/components/UI/VirtualScrollerMasonry.svelte";
  import { derived, get } from "svelte/store";
  import Button from "@/components/UI/Button.svelte";
  import { showErrorToast } from "@/lib/toast";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import RecentlyPlayedScroller from "@/components/Home/RecentlyPlayedScroller.svelte";
  import GameCard from "@/components/UI/GameCard.svelte";
  import { formatLastPlayed, localStorageWritable } from "@/lib/utils";
  import Card from "@/components/UI/Card.svelte";
  import ArrowButton from "@/components/Home/ArrowButton.svelte";
  import { onMount, tick } from "svelte";
  import { backgroundState } from "@/store/background";
  import { launchGame, startingGameIds } from "@/store/startProcessMap";
  import { listen } from "@tauri-apps/api/event";
  import DemoMatchingTrial from "@/components/Home/DemoMatchingTrial.svelte";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";

  import SessionLibrary from "@/components/Home/SessionLibrary.svelte";
  import { collectionElementsToOptions, useFilter } from "@/lib/filter";
  import { search } from "@/components/Sidebar/search";
  import { query } from "@/store/query";
  import { currentAttributes, currentSortOrder } from "@/store/viewSettings";
  export let collectionLayout = false;

  const isDemoBuild = import.meta.env.BASE_URL === "./";

  let scrollable: RecentlyPlayedScroller | null = null;
  let shortcutGameId: number | null = null;

  onMount(() => {
    backgroundState.set({
      imageUrl: null,
      opacity: 0,
    });

    const loadShortcutGameId = async () => {
      const savedShortcutGameId = await commandGetAppSetting("shortcut_game_id");
      const parsed = Number(savedShortcutGameId);
      shortcutGameId = Number.isFinite(parsed) ? parsed : null;
    };

    const reloadShortcutGameId = () =>
      loadShortcutGameId().catch((error) => {
        reportError("home.shortcut.load", error);
      });

    void reloadShortcutGameId();
    void sidebarCollectionElements.load().catch((error) => {
      reportError("home.collection.load", error);
    });
    return manageAsyncCleanup(
      listen("shortcut-game-changed", () => {
        void reloadShortcutGameId();
      }),
      (error) => reportError("home.shortcut.listen", error),
    );
  });

  $: if ($recentlyPlayed && scrollable) {
    const currentScrollable = scrollable;
    tick().then(() => {
      if (typeof currentScrollable?.reInit === "function") {
        currentScrollable.reInit();
      }
    });
  }

  import Skeleton from "@/components/UI/Skeleton.svelte";

  let isOpenGettingStarted = true;

  const loading = sidebarCollectionElements.loading;
  const collectionError = sidebarCollectionElements.error;
  // Embedded screens do not mount Sidebar, which normally owns filtering.
  const sessionShown = () => {
    const options = derived(sidebarCollectionElements, collectionElementsToOptions);
    const {filtered} = useFilter(query, options, () => get(options));
    return derived([filtered, currentAttributes, currentSortOrder], ([matches,attributes,order]) => search(matches,attributes,order));
  };
  const shown = collectionLayout ? sessionShown() : sidebarCollectionElements.shown;
  const flattenShown = derived(shown, ($shown) =>
    $shown.flatMap((v) => v.elements),
  );
  $: shortcutGame =
    shortcutGameId === null
      ? null
      : $sidebarCollectionElements.find((v) => v.id === shortcutGameId) ?? null;

  const retryCollection = () => {
    void sidebarCollectionElements.load().catch((error) => {
      reportError("home.collection.retry", error);
    });
  };

  const recentlyPlayed = derived(flattenShown, ($flattenShown) =>
    $flattenShown
      .filter((v) => v.lastPlayAt)
      .sort((a, b) => {
        const dateA = new Date(a.lastPlayAt!);
        const dateB = new Date(b.lastPlayAt!);
        return dateB.getTime() - dateA.getTime();
      })
      .slice(0, 10),
  );

  let innerWidth = 0;

  const isAdminRecord = localStorageWritable<Record<number, boolean>>(
    "play-admin-cache",
    {},
  );

  const handlePlay = async (id: number) => {
    let _isAdmin = false;
    const cache = $isAdminRecord[id];
    if (cache) {
      _isAdmin = cache;
    }
    try {
      await launchGame(id, _isAdmin);
    } catch (e) {
      reportError("game.play.home", e);
      showErrorToast(getFriendlyErrorMessage(e, "ゲームの起動に失敗しました"));
    }
  };

  $: shortcutGameIsLaunching =
    shortcutGameId !== null && $startingGameIds.has(shortcutGameId);
</script>

<svelte:window bind:innerWidth />

{#if collectionLayout}
  <SessionLibrary collection={$sidebarCollectionElements} elements={$flattenShown} recent={$recentlyPlayed} featured={shortcutGame ?? $recentlyPlayed[0] ?? null} loading={$loading} error={$collectionError} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} on:retry={retryCollection} />
{:else}

<VirtualScroller
  className="p-8"
  scrollToTopOnMount
  let:containerHeight
  let:contentsWidth
  let:contentsScrollY
  let:setVirtualHeight
>
  <div class="space-y-8 mb-2" slot="header">
    {#if isDemoBuild}
      <DemoMatchingTrial />
    {/if}

    <div class="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-6">
      {#if $loading}
        <div class="p-6 rounded-xl glass space-y-3">
          <Skeleton width="40%" height="1.5rem" />
          <div class="space-y-2">
            <Skeleton width="100%" height="1rem" />
            <Skeleton width="80%" height="1rem" />
          </div>
        </div>
        <div class="p-6 rounded-xl glass space-y-3">
          <Skeleton width="30%" height="1.5rem" />
          <div class="space-y-2">
            <Skeleton width="60%" height="1rem" />
            <Skeleton width="50%" height="1rem" />
          </div>
        </div>
      {:else if $collectionError}
        <Card title="ゲーム一覧を読み込めませんでした">
          <p>{$collectionError}</p>
          <Button
            text="再読み込み"
            variant="accent"
            appendClass="mt-3"
            on:click={retryCollection}
          />
        </Card>
      {:else if $sidebarCollectionElements.length === 0 && isOpenGettingStarted}
        <Card title="はじめに">
          持っているゲームをこのランチャーに登録してみましょう。画面左上にある「ゲーム追加」ボタンから追加できます。また、実行ファイルをこの画面に直接ドラッグ＆ドロップすることでも登録可能です。
        </Card>
      {/if}
    </div>

    <!-- Recently Played Section -->
    {#if $loading}
      <div class="space-y-2">
        <div class="flex items-center">
          <Skeleton width="150px" height="1.5rem" />
        </div>
        <div class="flex gap-4 overflow-hidden">
          {#each Array(5) as _}
            <div class="flex-shrink-0" style="width: 10rem;">
              <div class="aspect-[4/5] rounded-lg overflow-hidden mb-1">
                <Skeleton width="100%" height="100%" />
              </div>
              <Skeleton width="80%" height="0.8rem" />
            </div>
          {/each}
        </div>
      </div>
    {:else if shortcutGame || $recentlyPlayed.length > 0}
      {@const TARGET_AREA =
        innerWidth < 768 ? 50000 : innerWidth < 1280 ? 70000 : 100000}
      {@const imageWidth = (() => {
        if (shortcutGame?.thumbnailWidth && shortcutGame.thumbnailHeight) {
          const ratio = shortcutGame.thumbnailWidth / shortcutGame.thumbnailHeight;
          let w = Math.sqrt(TARGET_AREA * ratio);
          let h = w / ratio;
          const MAX_HEIGHT = 320;
          if (h > MAX_HEIGHT) {
            h = MAX_HEIGHT;
            w = h * ratio;
          }
          return w;
        }
        return 192; // Default width (w-48)
      })()}

      {#if shortcutGame}
        {@const heroGame = shortcutGame}
        <!-- Hero Section for Shortcut Game -->
        <div
          role="button"
          tabindex="0"
          on:click={() =>
            push(workPath(heroGame.id, heroGame.gamename))}
          on:keydown={(e) =>
            e.key === "Enter" &&
            push(workPath(heroGame.id, heroGame.gamename))}
          class="relative w-full h-[400px] rounded-lg overflow-hidden group mb-8 block cursor-pointer"
        >
          <!-- Background Image -->
          <div class="absolute inset-0 z-0">
            {#if heroGame.thumbnail}
              <img
                src={`${convertFileSrc(heroGame.thumbnail)}?v=${heroGame.updatedAt}`}
                alt={heroGame.gamename}
                class="w-full h-full object-cover opacity-60 blur-md scale-105 transition-transform duration-700 group-hover:scale-110"
              />
            {:else}
              <div class="w-full h-full bg-bg-secondary/50" />
            {/if}
            <div
              class="absolute inset-0 bg-gradient-to-t from-bg-primary via-bg-primary/50 to-transparent"
            />
            <div
              class="absolute inset-0 bg-gradient-to-r from-bg-primary/80 via-transparent to-transparent"
            />
          </div>

          <!-- Content -->
          <div class="relative z-10 h-full flex items-end p-8 gap-8">
            <!-- カバー画像 -->

            <div
              class="shrink-0 rounded-md overflow-hidden shadow-2xl transform transition-transform duration-300 group-hover:-translate-y-2"
              style="width: {imageWidth}px;"
            >
              <img
                src={heroGame.thumbnail
                  ? `${convertFileSrc(heroGame.thumbnail)}?v=${heroGame.updatedAt}`
                  : ""}
                alt="カバー画像"
                class="w-full h-auto"
              />
            </div>

            <!-- Info -->
            <div class="flex-1 mb-2">
              <div class="flex items-center gap-3 mb-2">
                <span class="text-text-tertiary text-sm">
                  ショートカット
                  {#if heroGame.lastPlayAt}
                    / 最終プレイ: {formatLastPlayed(heroGame.lastPlayAt)}
                  {/if}
                </span>
              </div>

              <h2
                class="text-4xl font-bold text-white mb-6 drop-shadow-lg line-clamp-2"
              >
                {heroGame.gamename}
              </h2>

              <div class="flex gap-4">
                <Button
                  text={shortcutGameIsLaunching ? "起動中…" : "今すぐプレイ"}
                  leftIcon="i-material-symbols-play-arrow-rounded"
                  variant="accent"
                  disabled={shortcutGameIsLaunching}
                  appendClass="!px-8 !py-3 !text-lg shadow-lg shadow-accent-accent/20"
                  on:click={(e) => {
                    e.stopPropagation();
                    handlePlay(heroGame.id);
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      {/if}

      <!-- Recent History Scroller -->
      {#if $recentlyPlayed.length > 0}
        <div class="space-y-2">
          <div class="flex items-center">
            <h3 class="text-text-primary text-h3 font-medium mr-auto">
              最近の履歴
            </h3>
            <div class="flex items-center">
              <ArrowButton back on:click={() => scrollable?.scrollPrev?.()} />
              <ArrowButton on:click={() => scrollable?.scrollNext?.()} />
            </div>
          </div>
          <div class="relative">
            <RecentlyPlayedScroller bind:this={scrollable}>
              {#each $recentlyPlayed as element (element.id)}
                {@const isPortrait =
                  element.thumbnailHeight &&
                  element.thumbnailWidth &&
                  element.thumbnailHeight > element.thumbnailWidth}
                {@const ar = isPortrait ? 4 / 5 : 5 / 4}
                {@const heightRem = 13}
                {@const widthRem = heightRem * ar}
                <div
                  class="embla__slide flex-shrink-0"
                  style="flex: 0 0 {widthRem}rem; padding-left: 1rem;"
                >
                  <div class="text-sm text-text-tertiary px-1 truncate mb-1">
                    {formatLastPlayed(element.lastPlayAt)}
                  </div>
                  <div style="height: {heightRem}rem;" class="w-full">
                    <GameCard
                      collectionElement={element}
                      isLaunching={$startingGameIds.has(element.id)}
                      on:play={(event) => void handlePlay(event.detail.id)}
                    />
                  </div>
                </div>
              {/each}
            </RecentlyPlayedScroller>
          </div>
        </div>
      {/if}
    {/if}

    <div class="flex items-center gap-4 flex-wrap">
      <h3 class="text-text-primary text-h3 font-medium mr-auto">登録したゲーム</h3>
    </div>
  </div>

  {#if $loading}
    <div class="p-8 grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
      {#each Array(12) as _}
        <div class="space-y-2">
          <div class="aspect-[4/5] rounded-lg overflow-hidden">
            <Skeleton width="100%" height="100%" />
          </div>
          <Skeleton width="90%" height="1rem" />
        </div>
      {/each}
    </div>
  {:else}
    <VirtualScrollerMasonry
      elements={flattenShown}
      {setVirtualHeight}
      {contentsScrollY}
      {contentsWidth}
      {containerHeight}
      on:play={(event) => void handlePlay(event.detail.id)}
    />
  {/if}
</VirtualScroller>

{/if}
