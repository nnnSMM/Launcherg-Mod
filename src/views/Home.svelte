<script context="module" lang="ts">
  // Preserve the position while inspecting a game, but never across app launches.
  let lastView = { key: "", top: 0 };
</script>

<script lang="ts">
  import { commandGetAppSetting } from "@/lib/command";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import VirtualScroller from "@/components/UI/VirtualScroller.svelte";
  import RecentGames from "@/components/Home/RecentGames.svelte";
  import LibraryToolbar from "@/components/Home/LibraryToolbar.svelte";
  import LibraryShelf from "@/components/Home/LibraryShelf.svelte";
  import { derived, get } from "svelte/store";
  import Button from "@/components/UI/Button.svelte";
  import { showErrorToast } from "@/lib/toast";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { localStorageWritable } from "@/lib/utils";
  import Card from "@/components/UI/Card.svelte";
  import { onMount } from "svelte";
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

  const isDemoBuild = __PUBLIC_DEMO_BUILD__;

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

  import Skeleton from "@/components/UI/Skeleton.svelte";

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

  function rememberScroll(event: Event) {
    lastView.top = (event.currentTarget as HTMLElement).scrollTop;
  }
  let scroller: VirtualScroller;
  const selectedList = localStorageWritable("library-list-view", false);
  $: filtering = !!$query.trim() || $currentAttributes.some(attr => attr.enabled);
  $: picks = shortcutGame
    ? [shortcutGame, ...$recentlyPlayed.filter(item => item.id !== shortcutGame?.id)]
    : $recentlyPlayed;
  $: viewKey = JSON.stringify([$query, $currentAttributes, $currentSortOrder, $selectedList]);
  $: if (!collectionLayout && lastView.key !== viewKey) {
    lastView = { key: viewKey, top: 0 };
    scroller?.scrollToTop();
  }
</script>

{#if collectionLayout}
  <SessionLibrary collection={$sidebarCollectionElements} elements={$flattenShown} recent={$recentlyPlayed} loading={$loading} error={$collectionError} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} on:retry={retryCollection} />
{:else}
  <VirtualScroller bind:this={scroller} className="library-page" initialScrollTop={lastView.top} on:scroll={rememberScroll} let:containerHeight let:contentsWidth let:contentsScrollY let:setVirtualHeight>
    <div slot="header" class="intro">
      {#if $loading}
        <Skeleton width="100%" height="18rem" />
      {:else if $collectionError}
        <Card title="ゲーム一覧を読み込めませんでした">
          <p>{$collectionError}</p>
          <Button text="再読み込み" variant="accent" appendClass="mt-3" on:click={retryCollection} />
        </Card>
      {:else if !$sidebarCollectionElements.length}
        <div class="welcome">
          <h1>最初のゲームを追加しましょう</h1>
          <p>ゲームの実行ファイルをここにドロップして登録できます。</p>
          <button on:click={() => window.dispatchEvent(new Event("launcherg-open-import"))}>＋ ゲーム追加</button>
        </div>
      {:else}
        {#if !filtering && picks.length}
          <RecentGames games={picks} shortcutId={shortcutGameId} startingIds={$startingGameIds} on:play={event => void handlePlay(event.detail.id)} />
        {/if}
        <LibraryToolbar count={$flattenShown.length} list={$selectedList} on:view={event => selectedList.set(event.detail)} />
        {#if filtering && !$flattenShown.length}
          <p class="empty">条件に一致するゲームがありません。検索語や絞り込み条件を変更してください。</p>
        {/if}
      {/if}
    </div>
    <div slot="footer">
      {#if isDemoBuild}
        <details class="trial"><summary>フォルダ紐づけを試す</summary><DemoMatchingTrial /></details>
      {/if}
    </div>
    <LibraryShelf games={$loading || $collectionError ? [] : $flattenShown} list={$selectedList}
      {setVirtualHeight} {contentsScrollY} {contentsWidth} {containerHeight}
      on:play={event => void handlePlay(event.detail.id)} />
  </VirtualScroller>
{/if}

<style>
  :global(.library-page) {
    padding: clamp(16px, 2.3vw, 42px);
    color: rgb(var(--color-text-primary));
    overflow-anchor: none;
  }
  .trial { font-size: 12px; color: rgb(var(--color-text-tertiary)); padding-bottom: 14px; }
  summary { cursor: pointer; }
  summary:hover { color: var(--highlight); }
  .empty { padding: 3rem 0; text-align: center; color: rgb(var(--color-text-tertiary)); }
  .welcome { padding: 12% 5%; text-align: center; }
  h1 { font-size: 21px; font-weight: 700; }
  .welcome p { margin: 12px 0 24px; color: rgb(var(--color-text-tertiary)); font-size: 14px; }
  .welcome button { background: var(--action); padding: 12px 20px; border-radius: 8px; color: white; font-weight: 600; }
</style>
