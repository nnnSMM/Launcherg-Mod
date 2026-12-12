<script lang="ts">
  import { commandGetAppSetting } from "@/lib/command";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import VirtualScroller from "@/components/UI/VirtualScroller.svelte";
  import RecordShelf from "@/components/Home/RecordShelf.svelte";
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
  import { currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";
  export let collectionLayout = false;

  const isDemoBuild = import.meta.env.BASE_URL === "./";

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

  let scroller: VirtualScroller;
  $: {
    $query; $currentAttributes; $currentSortOrder;
    scroller?.scrollToTop();
  }
  const selectedList = localStorageWritable("library-list-view", false);
  $: filtering = !!$query.trim() || $currentAttributes.some(attr => attr.enabled);
  $: picks = shortcutGame
    ? [shortcutGame, ...$recentlyPlayed.filter(item => item.id !== shortcutGame?.id)]
    : $recentlyPlayed.length ? $recentlyPlayed : $flattenShown.slice(0, 10);
  function resetFilters() {
    query.set("");
    for (const attr of $currentAttributes) if (attr.enabled) toggleAttribute(attr.key);
  }
</script>

{#if collectionLayout}
  <SessionLibrary collection={$sidebarCollectionElements} elements={$flattenShown} recent={$recentlyPlayed} loading={$loading} error={$collectionError} startingIds={$startingGameIds} on:play={(event) => void handlePlay(event.detail.id)} on:retry={retryCollection} />
{:else}
  <VirtualScroller bind:this={scroller} className="record-library" scrollToTopOnMount let:containerHeight let:contentsWidth let:contentsScrollY let:setVirtualHeight>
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
          <RecordShelf games={picks} shortcutId={shortcutGameId} startingIds={$startingGameIds} on:play={event => void handlePlay(event.detail.id)} />
        {/if}
        <header>
          <h2>{filtering ? "検索結果" : "コレクション"}</h2>
          <span class="count">{$flattenShown.length}</span>
          {#if filtering}
            <button class="clear" on:click={resetFilters}>条件をクリア</button>
          {/if}
          <div class="modes">
            <button aria-label="表紙で表示" aria-pressed={!$selectedList} on:click={() => $selectedList = false}><span class="i-material-symbols-grid-view-rounded"></span></button>
            <button aria-label="リストで表示" aria-pressed={$selectedList} on:click={() => $selectedList = true}><span class="i-material-symbols-view-list-rounded"></span></button>
          </div>
        </header>
        {#if filtering && !$flattenShown.length}
          <p class="empty">条件に一致するゲームがありません。</p>
        {/if}
      {/if}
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
  :global(.record-library) { padding:clamp(16px,2.2vw,42px); color:rgb(var(--color-text-primary)); overflow-anchor:none; }
  header,.modes { display:flex; align-items:center; }
  header { padding:24px 0 18px; gap:12px; flex-wrap:wrap; }
  h1,h2 { font-size:21px; font-weight:750; letter-spacing:-.025em; }
  .count { font:600 14px monospace; color:var(--record-ink); }
  .modes { margin-left:auto; gap:3px; }
  .clear,.modes button { background:transparent; }
  .modes button { display:grid; place-items:center; width:34px; height:32px; font-size:20px; border-radius:5px; color:rgb(var(--color-text-tertiary)); }
  .modes button:hover,.modes button[aria-pressed=true] { background:rgb(var(--color-bg-tertiary)); color:rgb(var(--color-text-primary)); }
  .clear,.trial { font-size:12px; color:rgb(var(--color-text-tertiary)); }
  .trial { padding-bottom:14px; }
  summary { cursor:pointer; }
  .clear:hover,summary:hover { color:var(--record-ink); }
  .empty { padding:3rem 0; text-align:center; }
  .welcome { border:1px dashed var(--record-ink); padding:12% 5%; text-align:center; border-radius:12px; margin-bottom:16px; }
  .welcome p { margin:12px 0 24px; font-size:14px; }
  .welcome button { background:#ff7045; padding:12px 20px; border-radius:6px; color:#211b16; font-weight:bold; }
</style>
