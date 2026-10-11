<script lang="ts">
  import { commandGetAppSetting } from "@/lib/command";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { link } from "svelte-spa-router";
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
  import { currentAttributes, toggleAttribute } from "@/store/viewSettings";
  import { query } from "@/store/query";
  import type { AttributeKey } from "@/components/Sidebar/searchAttributes";
  import type { NativeLayout } from "@/lib/designPack";
  export let layout: NativeLayout = "glass";
  export let folio = false;
  import { collectionElementsToOptions, useFilter } from "@/lib/filter";
  import { search } from "@/components/Sidebar/search";
  import AtelierFeature from "@/components/Home/AtelierFeature.svelte";
  import AtelierShelf from "@/components/Home/AtelierShelf.svelte";
  import OrbitStage from "@/components/Home/OrbitStage.svelte";
  import OrbitList from "@/components/Home/OrbitList.svelte";
  import IndexDesk from "@/components/Home/IndexDesk.svelte";
  import IndexCatalogue from "@/components/Home/IndexCatalogue.svelte";
  import Search from "@/components/Sidebar/Search.svelte";
  import { PLAY_STATUS_KEYS } from "@/components/Sidebar/searchAttributes";
  import { currentSortOrder } from "@/store/viewSettings";
  import { showSidebar } from "@/store/showSidebar";
  import SessionLibrary from "@/components/Home/SessionLibrary.svelte";
  import SessionPlayer from "@/components/Home/SessionPlayer.svelte";
  import type { CollectionElement } from "@/lib/types";

  const isDemoBuild = __PUBLIC_DEMO_BUILD__;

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
  const options = derived(sidebarCollectionElements, collectionElementsToOptions);
  const { filtered } = useFilter(query, options, () => get(options));
  const shown = derived([filtered, currentAttributes, currentSortOrder], ([matches, attributes, order]) => search(matches, attributes, order));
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

  $: featuredGame = folio ? shortcutGame : shortcutGame ?? $recentlyPlayed[0] ?? null;
  $: folioResumeGame = $sidebarCollectionElements
    .filter((element) => element.lastPlayAt && Number.isFinite(new Date(element.lastPlayAt).getTime()))
    .reduce((latest, element) => !latest || new Date(element.lastPlayAt!).getTime() > new Date(latest.lastPlayAt!).getTime() ? element : latest, null as CollectionElement | null);
  $: featuredGameIsLaunching =
    featuredGame !== null && $startingGameIds.has(featuredGame.id);

  const quickFilters: { key: AttributeKey; label: string }[] = [
    { key: "playing", label: "プレイ中" },
    { key: "unplayed", label: "未プレイ" },
    { key: "like", label: "お気に入り" },
    { key: "exist_path", label: "インストール済み" },
  ];
  const clearFilters = () => {
    query.set("");
    for (const attribute of $currentAttributes) {
      if (attribute.enabled) toggleAttribute(attribute.key);
    }
  };
</script>

<svelte:window bind:innerWidth />

{#if layout === "session"}
  <SessionLibrary collection={$sidebarCollectionElements} elements={$flattenShown} recent={$recentlyPlayed} featured={featuredGame} loading={$loading} error={$collectionError} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} on:retry={retryCollection} />
{:else}
<div class="restored-home" class:folio-home={folio}>
<VirtualScroller
  className="library-home"
  scrollToTopOnMount
  let:containerHeight
  let:contentsWidth
  let:contentsScrollY
  let:setVirtualHeight
>
  <div class="home-sections" slot="header">
    {#if layout !== "atelier"}
    <header class="home-intro">
      <div>
        <h1>{layout === "orbit" ? "ホーム" : layout === "index" ? "ライブラリ" : "ゲームライブラリ"}</h1>
        {#if layout !== "orbit" && layout !== "index"}<p>遊びたい作品を、いつでもここから。</p>{/if}
      </div>
      <div class="home-summary">
        {#if !$loading && !$collectionError}
          <span class="home-count">{$flattenShown.length} / {$sidebarCollectionElements.length} 作品</span>
        {/if}
        {#if isDemoBuild && (layout === "orbit" || layout === "index")}
          <details class="home-demo-trial">
            <summary>フォルダ紐づけを試す</summary>
            <DemoMatchingTrial />
          </details>
        {/if}
      </div>
    </header>
    {/if}
    {#if layout === "index" && !$showSidebar}
      <div class="index-search-workspace">
        <Search compact bind:query={$query} bind:order={$currentSortOrder} playStatusAttributes={$currentAttributes.filter(attribute => PLAY_STATUS_KEYS.includes(attribute.key))} otherAttributes={$currentAttributes.filter(attribute => !PLAY_STATUS_KEYS.includes(attribute.key))} on:toggleAttributeEnabled={(event) => toggleAttribute(event.detail.key)} />
      </div>
    {/if}
    {#if isDemoBuild && layout !== "atelier" && layout !== "orbit" && layout !== "index"}
      <details class="home-demo-trial">
        <summary>フォルダ紐づけを試す</summary>
        <DemoMatchingTrial />
      </details>
    {/if}

    <div class="home-notices grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-6">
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
          持っているゲームをこのランチャーに登録してみましょう。画面上部の「ゲーム追加」ボタンから追加できます。また、実行ファイルをこの画面に直接ドラッグ＆ドロップすることでも登録可能です。
        </Card>
      {/if}
    </div>

    <!-- Recently Played Section -->
    {#if $loading}
      {#if !folio}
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
      {/if}
    {:else if layout === "atelier"}
      {#if !folio}
      <AtelierFeature featured={featuredGame} recent={$recentlyPlayed} shortcut={!!shortcutGame} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} />
      {/if}
    {:else if layout === "orbit"}
      <OrbitStage featured={featuredGame} recent={$recentlyPlayed} shortcut={!!shortcutGame} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} />
    {:else if layout === "index"}
      <IndexDesk featured={featuredGame} recent={$recentlyPlayed} shortcut={!!shortcutGame} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} />
    {:else if shortcutGame || $recentlyPlayed.length > 0}
      {@const TARGET_AREA =
        innerWidth < 768 ? 50000 : innerWidth < 1280 ? 70000 : 100000}
      {@const imageWidth = (() => {
        if (featuredGame?.thumbnailWidth && featuredGame.thumbnailHeight) {
          const ratio = featuredGame.thumbnailWidth / featuredGame.thumbnailHeight;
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

      {#if featuredGame}
        {@const heroGame = featuredGame}
        <!-- Hero Section for Shortcut Game -->
        <section class="home-feature relative w-full overflow-hidden" aria-label={shortcutGame ? "ショートカットのゲーム" : "前回遊んだゲーム"}>
          <!-- Background Image -->
          <div class="absolute inset-0 z-0">
            {#if heroGame.thumbnail}
              <img
                src={`${convertFileSrc(heroGame.thumbnail)}?v=${heroGame.updatedAt}`}
                alt={heroGame.gamename}
                class="w-full h-full object-cover opacity-60 blur-md scale-105"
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
          <div class="home-feature-content relative z-10 h-full">
            <!-- カバー画像 -->

            <a
              href={workPath(heroGame.id, heroGame.gamename)}
              use:link
              aria-label={`${heroGame.gamename}の詳細`}
              class="home-feature-cover shrink-0 rounded-md overflow-hidden shadow-2xl"
              style="width: {imageWidth}px;"
            >
              <img
                src={heroGame.thumbnail
                  ? `${convertFileSrc(heroGame.thumbnail)}?v=${heroGame.updatedAt}`
                  : "/images/dummy_thumbnail.svg"}
                alt="カバー画像"
                class="w-full h-auto"
              />
            </a>

            <!-- Info -->
            <div class="home-feature-info">
              <div class="flex items-center gap-3 mb-2">
                <span class="text-text-tertiary text-sm">
                  {shortcutGame ? "ショートカット" : "前回遊んだ作品"}
                  {#if heroGame.lastPlayAt}
                    / 最終プレイ: {formatLastPlayed(heroGame.lastPlayAt)}
                  {/if}
                </span>
              </div>

              <h2
                class="home-feature-title font-bold text-text-primary drop-shadow-lg line-clamp-2"
              >
                <a href={workPath(heroGame.id, heroGame.gamename)} use:link>{heroGame.gamename}</a>
              </h2>

              <div class="flex gap-4">
                <Button
                  text={featuredGameIsLaunching ? "起動中…" : "今すぐプレイ"}
                  leftIcon="i-material-symbols-play-arrow-rounded"
                  variant="primary"
                  disabled={featuredGameIsLaunching || !(heroGame.exePath || heroGame.lnkPath)}
                  appendClass="home-play !h-11 !px-6 shadow-lg"
                  on:click={() => handlePlay(heroGame.id)}
                />
              </div>
              {#if !(heroGame.exePath || heroGame.lnkPath)}
                <p class="mt-2 text-sm text-text-tertiary">詳細画面で実行ファイルを登録すると起動できます。</p>
              {/if}
            </div>
          </div>
        </section>
      {/if}

      <!-- Recent History Scroller -->
      {#if $recentlyPlayed.length > 0}
        <section class="home-recent space-y-3" aria-label="最近の履歴">
          <div class="home-section-heading flex items-center">
            <h2 class="text-text-primary text-h3 font-medium mr-auto">
              最近の履歴
            </h2>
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
                {@const heightRem = 10}
                {@const widthRem = Math.max(12, heightRem * ar)}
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
        </section>
      {/if}
    {/if}

    <div class="home-section-heading flex items-center gap-4 flex-wrap">
      <h2 class="text-text-primary text-h3 font-medium mr-auto">登録したゲーム</h2>
      <span class="text-sm text-text-tertiary">{$flattenShown.length}{#if layout === "atelier"} / {$sidebarCollectionElements.length}{/if} 作品</span>
      {#if layout === "atelier" && isDemoBuild}
        <details class="home-demo-trial">
          <summary>フォルダ紐づけを試す</summary>
          <DemoMatchingTrial />
        </details>
      {/if}
    </div>
    <div class="home-quick-filters" role="group" aria-label="ライブラリの絞り込み">
      {#each quickFilters as filter}
        <button
          type="button"
          aria-pressed={$currentAttributes.some((attribute) => attribute.key === filter.key && attribute.enabled)}
          on:click={() => toggleAttribute(filter.key)}
        >{filter.label}</button>
      {/each}
      {#if $query || $currentAttributes.some((attribute) => attribute.enabled)}
        <button type="button" class="clear-filters" on:click={clearFilters}>絞り込みを解除</button>
      {/if}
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
  {:else if !$collectionError && $sidebarCollectionElements.length > 0 && $flattenShown.length === 0}
    <div class="home-empty">
      <h2>条件に合う作品がありません</h2>
      <p>検索文字や絞り込みを変更してみてください。</p>
      <Button text="絞り込みを解除" on:click={clearFilters} />
    </div>
  {:else}
    <svelte:component
      this={layout === "atelier" ? AtelierShelf : layout === "orbit" ? OrbitList : layout === "index" ? IndexCatalogue : VirtualScrollerMasonry}
      elements={flattenShown}
      {setVirtualHeight}
      {contentsScrollY}
      {contentsWidth}
      {containerHeight}
      on:play={(event) => void handlePlay(event.detail.id)}
    />
  {/if}
</VirtualScroller>
  {#if folio}
    <SessionPlayer resume selected={folioResumeGame} loading={$loading} error={$collectionError} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} />
  {/if}
</div>
{/if}

<style>
  .restored-home{height:100%;min-height:0}
  .folio-home{display:grid;grid-template-rows:minmax(0,1fr) auto;height:100%;min-height:0}
  .folio-home :global(.library-home){min-height:0}
</style>
