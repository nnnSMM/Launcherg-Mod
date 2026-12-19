<script lang="ts">
  import { onMount } from "svelte";
  import { derived, get, readable, writable } from "svelte/store";
  import type {
    CollectionElement,
    PlayStatus as PlayStatusType,
  } from "@/lib/types";
  import { PlayStatus } from "@/lib/types";
  import { isCurrentPlayStatus, playStatusFilterKey } from "@/lib/playStatus";
  import {
    commandGetAllElements,
    commandUpdatePlayStatusBatch,
  } from "@/lib/command";
  import { bulkEditorSelection } from "@/store/pageSession";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { showInfoToast, showErrorToast } from "@/lib/toast";
  import Button from "@/components/UI/Button.svelte";
  import LibraryToolbar from "@/components/Home/LibraryToolbar.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import VirtualScroller from "@/components/UI/VirtualScroller.svelte";
  import MasonryLayoutForPlayStatus from "@/components/PlayStatusBulkEditor/MasonryLayoutForPlayStatus.svelte";
  import { usePlayStatusVirtualScrollerMasonry } from "@/components/PlayStatusBulkEditor/usePlayStatusVirtualScrollerMasonry";
  import GameListLayout from "@/components/PlayStatusBulkEditor/GameListLayout.svelte";
  import { dragSelection } from "@/components/PlayStatusBulkEditor/dragSelection";
  import { localStorageWritable } from "@/lib/utils";
  import { backgroundState } from "@/store/background";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";

  import { query as textQueryStore } from "@/store/query";
  import {
    currentSortOrder,
    currentAttributes,
    clearLibraryFilters,
    toggleAttribute,
  } from "@/store/viewSettings";
  import { search } from "@/components/Sidebar/search";
  import { collectionElementsToOptions, useFilter } from "@/lib/filter";

  import { selectAll, deselectAll, toggleAll } from "@/lib/selection";
  export let sectioned = false;
  export let journal = false;
  let controlsOpen = window.innerWidth >= 850;

  const allGamesFromApi = writable<CollectionElement[]>([]);
  const selectedGameIdsStore = bulkEditorSelection;
  const batchSize = 64;
  function replaceGames(games: CollectionElement[]) {
    allGamesFromApi.set(games);
    const availableIds = new Set(games.map(game => game.id));
    const remaining = new Set([...$selectedGameIdsStore].filter(id => availableIds.has(id)));
    if (remaining.size !== $selectedGameIdsStore.size) selectedGameIdsStore.set(remaining);
  }
  let targetPlayStatusStore = localStorageWritable<PlayStatusType>(
    "bulkEditorTargetPlayStatus",
    PlayStatus.Unplayed,
  );
  $: if ($targetPlayStatusStore === PlayStatus.LegacyShelved) {
    targetPlayStatusStore.set(PlayStatus.Interrupted);
  }
  let isLoading = true;
  let loadError = "";
  let isDisposed = false;
  let loadRequestId = 0;
  let isSaving = false;
  let saveProgress = 0;
  let saveTotal = 0;
  $: isControlDisabled = isLoading || isSaving;
  type ViewMode = "masonry" | "list";
  let viewModeStore = localStorageWritable<ViewMode>(
    "playStatusEditorViewMode",
    "masonry",
  );

  const tileOptions = { minItemWidth: 216, itemGap: 12, titleAreaHeight: 70, placeholderAspectRatio: 3 / 4, tileInternalPadding: 8 };
  const previewWidth = writable(0);
  const previewHeight = writable(0);
  // 既に絞り込み済みの先頭だけを使い、読み込み中に全作品を再配置しない。
  function previewGames() {
    const games: CollectionElement[] = [];
    for (const group of get(sidebarCollectionElements.shown)) {
      games.push(...group.elements.slice(0, 16 - games.length));
      if (games.length === 16) break;
    }
    return games;
  }
  $: initialLoad = isLoading && !$allGamesFromApi.length;
  const preview = writable<CollectionElement[]>([]);
  $: preview.set(initialLoad && $viewModeStore === "masonry" ? previewGames() : []);
  const { visibleLayouts } = usePlayStatusVirtualScrollerMasonry(
    preview, () => {}, previewWidth, readable(0), previewHeight, tileOptions,
  );

  const loadGames = async () => {
    if (isLoading && loadRequestId > 0) return;
    const requestId = ++loadRequestId;
    isLoading = true;
    loadError = "";
    try {
      const games = await commandGetAllElements();
      if (!isDisposed && requestId === loadRequestId) {
        replaceGames(games);
      }
    } catch (e) {
      if (!isDisposed && requestId === loadRequestId) {
        loadError = getFriendlyErrorMessage(
          e,
          "ゲームリストの読み込みに失敗しました",
        );
        reportError("bulk.playStatus.load", e);
        showErrorToast(loadError);
      }
    } finally {
      if (!isDisposed && requestId === loadRequestId) {
        isLoading = false;
      }
    }
  };

  onMount(() => {
    // Clear background image
    backgroundState.set({
      imageUrl: null,
      opacity: 0,
    });

    isDisposed = false;
    void loadGames();
    return () => {
      isDisposed = true;
      loadRequestId += 1;
    };
  });

  const options = derived(allGamesFromApi, collectionElementsToOptions);
  const { filtered } = useFilter(textQueryStore, options, () => get(options), 0);
  const processedDisplayGames = derived(
    [allGamesFromApi, filtered, currentAttributes, currentSortOrder],
    ([games, matches, attributes, order]) => {
      const subset = matches.length === games.length ? null : matches;
      return search(subset, attributes, order, games).flatMap(group => group.elements);
    },
  );

  let footerWidth = 0;
  const paintGames = (games: { id: number }[], select: boolean) => {
    if (isSaving) return;
    const apply = select ? selectAll : deselectAll;
    selectedGameIdsStore.update(ids => apply(games, ids));
  };
  const toggleGameSelection = (gameId: number) => {
    if (isSaving) return;
    selectedGameIdsStore.update(ids => toggleAll([{ id: gameId }], ids));
  };

  const changeVisibleSelection = (apply: typeof selectAll) => () => {
    if (isSaving) return;
    selectedGameIdsStore.update(ids => apply($processedDisplayGames, ids));
  };
  const handleSelectAll = changeVisibleSelection(selectAll);
  const handleDeselectAll = changeVisibleSelection(deselectAll);
  const handleToggleAll = changeVisibleSelection(toggleAll);

  const handleTargetPlayStatusChange = (newStatus: PlayStatusType) => {
    if (isSaving) return;
    targetPlayStatusStore.set(newStatus);
  };

  const handleBulkUpdate = async () => {
    if (isSaving) return;
    const currentSelectedIds = [...$selectedGameIdsStore];
    if (currentSelectedIds.length === 0) {
      showInfoToast("一括設定するゲームを選択してください。");
      return;
    }
    const targetPlayStatus = $targetPlayStatusStore;
    if (!isCurrentPlayStatus(targetPlayStatus)) {
      showErrorToast("変更先のプレイ状況を選び直してください。");
      return;
    }
    isSaving = true;
    saveProgress = 0;
    saveTotal = currentSelectedIds.length;
    let successCount = 0;

    // Rebuild search and masonry once, after all confirmed batches.
    const applyConfirmed = () => {
      if (!successCount) return;
      const changed = new Set(currentSelectedIds.slice(0, successCount));
      allGamesFromApi.update(games => games.map(game =>
        changed.has(game.id) ? { ...game, playStatus: targetPlayStatus } : game,
      ));
    };
    try {
      while (successCount < currentSelectedIds.length) {
        if (isDisposed) return;
        const selection = $selectedGameIdsStore;
        const batch = currentSelectedIds.slice(successCount, successCount + batchSize);
        await commandUpdatePlayStatusBatch(batch, targetPlayStatus);
        successCount += batch.length;
        // Selection survives navigation. Never clear a newer selection on return.
        if (get(selectedGameIdsStore) === selection) {
          const remaining = new Set(selection);
          for (const id of batch) remaining.delete(id);
          selectedGameIdsStore.set(remaining);
        }
        if (isDisposed) return;
        saveProgress = successCount;
      }
      applyConfirmed();
      showInfoToast(`${successCount}件のゲームのプレイ状況を更新しました。`);
    } catch (error) {
      if (isDisposed) return;
      reportError("bulk.playStatus.update", error);
      showErrorToast(`プレイ状況の一括更新に失敗しました（${successCount}件は更新済み）。`);

      // 更新済みのDBを逆書込みしない。部分失敗時は実際の状態を再取得する。
      try {
        const games = await commandGetAllElements();
        if (isDisposed) return;
        replaceGames(games);
      } catch (error) {
        if (isDisposed) return;
        applyConfirmed();
        loadError = getFriendlyErrorMessage(error, "更新後のゲームリストの読み込みに失敗しました");
        reportError("bulk.playStatus.refresh", error);
        showErrorToast(loadError);
      }
    } finally {
      if (!isDisposed || successCount > 0) {
        try {
          await sidebarCollectionElements.refetch();
        } catch (error) {
          reportError("bulk.playStatus.sidebar.refresh", error);
          if (!isDisposed) showErrorToast(getFriendlyErrorMessage(error, "更新後の一覧再取得に失敗しました"));
        }
      }
      if (!isDisposed) {
        isSaving = false;
        saveProgress = 0;
        saveTotal = 0;
      }
    }
  };

  const playStatusOptions: {
    label: string;
    value: PlayStatusType;
    icon?: string;
  }[] = [
    {
      label: "未プレイ",
      value: PlayStatus.Unplayed,
      icon: "i-material-symbols-play-circle-outline-rounded",
    },
    {
      label: "プレイ中",
      value: PlayStatus.Playing,
      icon: "i-material-symbols-pause-circle-outline-rounded",
    },
    {
      label: "クリア済み",
      value: PlayStatus.Cleared,
      icon: "i-material-symbols-check-circle-outline-rounded",
    },
    {
      label: "中断",
      value: PlayStatus.Interrupted,
      icon: "i-material-symbols-stop-circle-outline-rounded",
    },
  ];
  $: visibleIds = new Set($processedDisplayGames.map(game => game.id));
  $: hiddenCount = [...$selectedGameIdsStore].filter(id => !visibleIds.has(id)).length;
</script>

<div class="bulk-editor p-4 md:p-6 h-full flex flex-col gap-4" class:session-bulk={sectioned} class:folio-bulk={journal}>
  {#if journal}
    <header class="folio-bulk-heading"><div><h1>状態編集</h1><p>作品を選び、変更先を決めて適用する。</p></div><span>{$processedDisplayGames.length} / {$allGamesFromApi.length}作品</span></header>
    <aside class="folio-bulk-controls" aria-label="状態の変更と絞り込み">
      <fieldset><legend>変更先の状態</legend><div class="folio-state-choices">{#each playStatusOptions as option}<button aria-pressed={$targetPlayStatusStore === option.value} disabled={isControlDisabled} on:click={() => handleTargetPlayStatusChange(option.value)}><span class={option.icon} aria-hidden="true" />{option.label}<span class="folio-choice-check" aria-hidden="true">✓</span></button>{/each}</div></fieldset>
      <p class="folio-bulk-hint">選択した作品に変更後の状態を表示します。適用するまで保存されません。</p>
      <fieldset><legend>一覧に表示する状態</legend><div class="folio-state-filters">{#each playStatusOptions as option}{@const filterKey = playStatusFilterKey[option.value]}<button aria-pressed={!!$currentAttributes.find(a => a.key === filterKey)?.enabled} disabled={isControlDisabled} on:click={() => toggleAttribute(filterKey)}><span>{option.label}</span><small>{$allGamesFromApi.filter(game => option.value === PlayStatus.Interrupted ? game.playStatus === PlayStatus.Interrupted || game.playStatus === PlayStatus.LegacyShelved : game.playStatus === option.value).length}</small></button>{/each}</div></fieldset>
    </aside>
    <div class="folio-bulk-tools"><label><span class="i-material-symbols-search-rounded" aria-hidden="true" /><input aria-label="状態編集の作品を検索" placeholder="作品名・ブランドで検索" bind:value={$textQueryStore} disabled={isControlDisabled} /></label><div class="folio-selection-tools"><button disabled={isControlDisabled} on:click={handleSelectAll} aria-label="表示中のすべてを選択">すべて選択</button><button disabled={isControlDisabled} on:click={handleDeselectAll} aria-label="表示中の選択をすべて解除">解除</button><button disabled={isControlDisabled} on:click={handleToggleAll} aria-label="表示中の選択状態を反転">反転</button><button aria-label="タイル表示" aria-pressed={$viewModeStore === "masonry"} disabled={isControlDisabled} on:click={() => viewModeStore.set("masonry")}><span class="i-material-symbols-view-module-outline-rounded" /></button><button aria-label="リスト表示" aria-pressed={$viewModeStore === "list"} disabled={isControlDisabled} on:click={() => viewModeStore.set("list")}><span class="i-material-symbols-view-list-outline-rounded" /></button></div></div>
  {:else if sectioned}
    <header class="session-bulk-heading"><div><h1>プレイ状況を整理</h1><p>作品を選び、まとめて状態を更新できます。</p></div><span>{$processedDisplayGames.length} / {$allGamesFromApi.length}作品</span></header>
    <details class="session-bulk-controls" bind:open={controlsOpen}>
      <summary>変更先・表示条件<span>{playStatusOptions.find(option => option.value === $targetPlayStatusStore)?.label}</span></summary>
      <div class="session-bulk-control-body">
        <fieldset><legend>変更先の状態</legend><div class="session-status-options">
          {#each playStatusOptions as option (option.value)}
            <button type="button" aria-pressed={$targetPlayStatusStore === option.value} disabled={isControlDisabled} on:click={() => handleTargetPlayStatusChange(option.value)}><span class={option.icon} aria-hidden="true" />{option.label}<span class="session-choice-mark" aria-hidden="true">✓</span></button>
          {/each}
        </div></fieldset>
        <p class="session-bulk-hint">選択した作品に変更後の状態を表示します。下の「適用」で保存されます。</p>
        <fieldset><legend>表示する状態</legend><div class="session-status-filters">
          {#each playStatusOptions as option (option.value)}
            {@const filterKey = playStatusFilterKey[option.value]}
            <button type="button" aria-pressed={!!$currentAttributes.find(a => a.key === filterKey)?.enabled} disabled={isControlDisabled} on:click={() => toggleAttribute(filterKey)}>{option.label}</button>
          {/each}
        </div></fieldset>
      </div>
    </details>
    <div class="session-bulk-tools">
      <label class="session-bulk-search"><span class="i-material-symbols-search-rounded" aria-hidden="true" /><input aria-label="状態編集の作品を検索" placeholder="作品名・ブランドで検索" bind:value={$textQueryStore} disabled={isControlDisabled} /></label>
      <div class="session-selection-tools">
        <button disabled={isControlDisabled} on:click={handleSelectAll} aria-label="表示中のすべてを選択">すべて選択</button>
        <button disabled={isControlDisabled} on:click={handleDeselectAll} aria-label="表示中の選択をすべて解除">選択を解除</button>
        <button disabled={isControlDisabled} on:click={handleToggleAll} aria-label="表示中の選択状態を反転">反転</button>
        <div class="session-view-switch"><button aria-label="タイル表示" aria-pressed={$viewModeStore === "masonry"} disabled={isControlDisabled} on:click={() => viewModeStore.set("masonry")}><span class="i-material-symbols-view-module-outline-rounded" /></button><button aria-label="リスト表示" aria-pressed={$viewModeStore === "list"} disabled={isControlDisabled} on:click={() => viewModeStore.set("list")}><span class="i-material-symbols-view-list-outline-rounded" /></button></div>
      </div>
    </div>
  {:else}
    <div class="bulk-controls">
      <LibraryToolbar title="プレイ状態の一括編集" count={initialLoad ? null : $processedDisplayGames.length}
        disabled={isControlDisabled} list={$viewModeStore === "list"}
        on:view={event => viewModeStore.set(event.detail ? "list" : "masonry")} />
      <div class="selection-actions">
        <button disabled={isControlDisabled || !$processedDisplayGames.length} on:click={handleSelectAll} aria-label="表示中のすべてを選択">すべて選択</button>
        <button disabled={isControlDisabled || hiddenCount === $selectedGameIdsStore.size} on:click={handleDeselectAll} aria-label="表示中の選択をすべて解除">選択を解除</button>
        <button disabled={isControlDisabled || !$processedDisplayGames.length} on:click={handleToggleAll} aria-label="表示中の選択状態を反転">選択を反転</button>
        {#if footerWidth > 500}<span>ドラッグで選択・解除</span>{/if}
      </div>
    </div>
  {/if}
  <div class="bulk-results flex-1 min-h-0 flex flex-col">
  {#if initialLoad}
    <div
      class="pending-games flex-1 overflow-hidden"
      role="status"
      aria-label="ゲーム一覧を読み込み中"
    >
      <span class="sr-only">読み込み中...</span>
      {#if $viewModeStore === "list"}
        <div class="p-2 md:p-4" aria-hidden="true">
          {#each Array(12) as _}
            <div class="flex items-center gap-3 mb-1.5 rounded-lg border border-transparent bg-bg-secondary p-3">
              <Skeleton width="40px" height="40px" />
              <div class="flex-1">
                <Skeleton width="min(60%, 18rem)" height="13px" />
                <Skeleton width="min(36%, 5rem)" height="10px" className="mt-2" />
              </div>
              <Skeleton width="20px" height="20px" className="rounded-full" />
            </div>
          {/each}
        </div>
      {:else}
        <div class="h-full" class:p-4={sectioned} class:p-1={!sectioned} aria-hidden="true">
          <div class="pending-tiles relative h-full" class:measured={$preview.length > 0}
            bind:clientWidth={$previewWidth} bind:clientHeight={$previewHeight}>
            {#each $preview.length ? $visibleLayouts : Array(16) as cell}
              <div class="rounded-[10px] bg-bg-secondary p-2" class:absolute={!!cell}
                style={cell ? `left:${cell.left}px;top:${cell.top}px;width:${cell.width}px` : undefined}>
                <div class="w-full aspect-[8/5]" style:height={cell ? cell.imgDisplayHeight + "px" : undefined}><Skeleton height="100%" /></div>
                <div class="h-[54px] px-2 pt-3">
                  <Skeleton width="82%" height="12px" />
                  <Skeleton width="34%" height="10px" className="mt-2" />
                </div>
              </div>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  {:else if loadError && $allGamesFromApi.length === 0}
    <div class="flex flex-1 flex-col items-center justify-center px-6 text-center" role="alert">
      <div class="i-material-symbols-error-outline-rounded mb-3 h-10 w-10 text-accent-error" />
      <p class="text-body text-text-primary">{loadError}</p>
      <Button
        text="再読み込み"
        variant="accent"
        appendClass="mt-4"
        on:click={() => void loadGames()}
        disabled={isLoading}
      />
    </div>
  {:else if $allGamesFromApi.length === 0}
    <div class="flex-1 flex items-center justify-center text-lg text-text-secondary">
      登録されているゲームがありません。
    </div>
  {:else if $processedDisplayGames.length === 0}
    <div class="session-bulk-empty" role="status">
      <h2>条件に一致するゲームがありません</h2>
      {#if hiddenCount}<p>非表示の{hiddenCount}件は選択したままです。</p>{/if}
      <Button text="すべてのゲームを表示" variant="normal" appendClass="mt-4 mx-auto" disabled={isSaving} on:click={clearLibraryFilters} />
    </div>
  {:else}
    {#if loadError}
      <div class="flex items-center justify-between gap-3 rounded-lg border border-accent-error/50 bg-accent-error/10 px-4 py-3 text-body2 text-accent-error" role="alert">
        <span>{loadError}</span>
        <Button
          text="再読み込み"
          variant="normal"
          on:click={() => void loadGames()}
          disabled={isLoading || isSaving}
        />
      </div>
    {/if}
    <div class="flex-1 min-h-0 overflow-hidden select-none" use:dragSelection={paintGames}>
      {#if $viewModeStore === "masonry"}
        <VirtualScroller
          className={sectioned ? "p-4" : "p-1"}
          let:setVirtualHeight
          let:contentsWidth
          let:contentsScrollY
          let:containerHeight
          let:contentsScrollTo
        >
          <MasonryLayoutForPlayStatus sectioned
            elementsStore={processedDisplayGames}
            selectedIdsStore={selectedGameIdsStore}
            previewTargetPlayStatus={$targetPlayStatusStore}
            onToggleSelection={toggleGameSelection}
            disabled={isSaving}
            {setVirtualHeight}
            {contentsScrollY}
            {contentsWidth}
            {containerHeight}
            {...tileOptions}
          />
        </VirtualScroller>
      {:else if $viewModeStore === "list"}
        <GameListLayout sectioned
          elementsStore={processedDisplayGames}
          selectedIdsStore={selectedGameIdsStore}
          previewTargetPlayStatus={$targetPlayStatusStore}
          onToggleSelection={toggleGameSelection}
          disabled={isSaving}
          itemHeight={72}
        />
      {/if}
    </div>
  {/if}
  </div>
  {#if sectioned}
    <footer class="session-bulk-footer" class:folio-bulk-footer={journal}>
      <div aria-live="polite"><strong>{$selectedGameIdsStore.size}作品を選択</strong><span>変更先: {playStatusOptions.find(option => option.value === $targetPlayStatusStore)?.label}</span></div>
      <button class="session-bulk-apply" disabled={$selectedGameIdsStore.size === 0 || isControlDisabled} on:click={handleBulkUpdate}>{isSaving ? `更新中 (${saveProgress}/${saveTotal})` : `選択した${$selectedGameIdsStore.size}作品に適用`}</button>
    </footer>
  {:else}
    <footer class="bulk-apply" bind:clientWidth={footerWidth}>
      <span aria-live="polite">選択中 ({$selectedGameIdsStore.size})
        {#if hiddenCount > 0}
          <small>うち非表示 {hiddenCount}件</small>
          <button disabled={isControlDisabled} on:click={() => selectedGameIdsStore.set(new Set())}>全選択を解除</button>
        {/if}
      </span>
      {#if footerWidth >= 782}
        <div class="target-choices" role="group" aria-label="変更先">
          {#each playStatusOptions as option}
            <button disabled={isControlDisabled} type="button" aria-pressed={option.value === $targetPlayStatusStore}
              on:click={() => handleTargetPlayStatusChange(option.value)}>
              <span aria-hidden="true" class={option.icon}></span>{option.label}
            </button>
          {/each}
        </div>
      {:else}
      <label>変更先
        <select bind:value={$targetPlayStatusStore} disabled={isControlDisabled}>
          {#each playStatusOptions as option}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
      </label>
      {/if}
      <button class="apply" disabled={!$selectedGameIdsStore.size || isControlDisabled} on:click={handleBulkUpdate}>
        {isSaving ? `更新中 (${saveProgress}/${saveTotal})` : `${$selectedGameIdsStore.size}件に適用`}
      </button>
    </footer>
  {/if}
</div>

<style>
  .bulk-editor:not(.session-bulk) { padding: clamp(16px, 2.3vw, 42px); padding-bottom: 16px; }
  .bulk-editor:not(.session-bulk) :global(.bulk-game-tile) { border-radius: 10px; box-shadow: none; }
  .bulk-editor:not(.session-bulk) :global(.bulk-game-tile:not([aria-pressed=true])) { border-color: transparent !important; background: rgb(var(--color-bg-secondary)) !important; }
  .bulk-editor:not(.session-bulk) :global(.bulk-game-tile:not([aria-pressed=true]):hover) { border-color: var(--color-border-primary) !important; }
  .bulk-editor:not(.session-bulk) :global(.bulk-game-tile > div:last-child) { text-align: left; padding-inline: 8px; }
  .bulk-editor:not(.session-bulk) :global(.bulk-game-tile .truncate) { font-size: 13px; color: rgb(var(--color-text-primary)) !important; font-weight: 600; }
  .bulk-controls { max-height: 38%; overflow-y: auto; flex-shrink: 0; }
  .pending-games { scrollbar-gutter: stable; }
  .pending-tiles:not(.measured) { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(216px, 100%), 1fr)); align-content: start; }
  .selection-actions,.bulk-apply,.bulk-apply label { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; }
  .selection-actions button,.bulk-apply select,.bulk-apply button {
    min-height: 34px;
    padding: 0 12px;
    background: rgb(var(--color-bg-secondary));
    color: rgb(var(--color-text-secondary));
    border: 1px solid var(--color-border-primary);
    border-radius: 7px;
    font-weight: 550;
  }
  .selection-actions button:disabled { opacity: .5; }
  .selection-actions > span { margin-left: auto; font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .target-choices { display: flex; gap: 2px; background: rgb(var(--color-bg-secondary)); border-radius: 9px; padding: 3px; }
  .target-choices button { display: flex; gap: 6px; align-items: center; border: 0; min-height: 32px; border-radius: 6px; }
  .target-choices button span { width: 16px; height: 16px; }
  .bulk-apply .target-choices button[aria-pressed="true"] { color: var(--highlight); background: var(--selection); }
  .selection-actions button:enabled:hover,.bulk-apply button:hover { background: rgb(var(--color-bg-tertiary)); }
  .bulk-apply { border-top: 1px solid var(--color-border-primary); padding-top: 14px; gap: 12px; }
  .bulk-apply > span { margin-right: auto; font-weight: 650; }
  .bulk-apply small { font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .bulk-apply .apply { color: white; background: var(--action); min-width: 110px; }
  .bulk-apply .apply:enabled:hover { background: var(--action-hover); }
  .bulk-apply button:disabled { background: rgb(var(--color-bg-tertiary)); color: rgb(var(--color-text-tertiary)); }
  .session-bulk-empty { margin: auto; text-align: center; font-size: 14px; overflow: auto; }
  .session-bulk-empty h2 { font-size: 17px; font-weight: 600; }
  .session-bulk-empty p { margin-top: 8px; color: rgb(var(--color-text-secondary)); }
  .bulk-results :global(.bulk-game-tile[aria-pressed=true]),.bulk-results :global(.bulk-game-row[aria-pressed=true]) {
    background: var(--selection) !important; border-color: var(--highlight) !important;
  }
  .bulk-results :global(.bulk-game-tile[aria-pressed=true] .image-container::before) {
    content: "✓"; position: absolute; top: 6px; left: 6px; width: 25px; height: 25px;
    display:grid; place-items:center; background:var(--action); color:white; border:2px solid white; border-radius:50%;
  }
  @media(max-width:560px) {
    .bulk-apply { gap: 6px; }
    .bulk-apply > span { width: 100%; }
    .bulk-apply .apply { margin-left: auto; min-width: 86px; }
    .selection-actions button { padding: 0 8px; }
  }
  .folio-bulk{display:grid;grid-template: auto auto minmax(0,1fr) auto / minmax(0,1fr) 236px;gap:20px 28px;padding:28px 32px 0;max-width:1600px;margin:auto;min-width:0;background:rgb(var(--color-bg-primary))}
  .folio-bulk-heading{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:16px}.folio-bulk-heading h1{font-size:26px;letter-spacing:-.04em;font-weight:600}.folio-bulk-heading p{font-size:12px;color:rgb(var(--color-text-tertiary));margin-top:8px}.folio-bulk-heading>span{font-size:12px;color:rgb(var(--color-text-tertiary));white-space:nowrap}
  .folio-bulk-controls{grid-column:2;grid-row:2/4;min-height:0;overflow-y:auto;padding:20px;background:rgb(var(--color-bg-secondary));border:1px solid var(--color-border-primary);border-radius:8px}.folio-bulk-controls legend{font-size:12px;font-weight:600;margin-bottom:14px}.folio-state-choices,.folio-state-filters{display:grid;gap:6px}.folio-bulk button{cursor:pointer;background:transparent;color:inherit;font:inherit;border-radius:5px;transition:background .15s}.folio-bulk button:disabled{opacity:.5;cursor:default}.folio-bulk button:focus-visible,.folio-bulk input:focus-visible{outline:2px solid rgb(var(--color-accent-accent));outline-offset:2px}.folio-bulk button:hover:not(:disabled){background:rgb(var(--color-bg-tertiary))}
  .folio-state-choices button{display:flex;align-items:center;gap:10px;border:1px solid var(--color-border-primary);padding:11px 12px;font-size:13px;text-align:left}.folio-state-choices button>span:first-child{width:18px;height:18px}.folio-state-choices button[aria-pressed=true]{background:rgba(var(--color-accent-primary),.13);border-color:rgb(var(--color-accent-accent));color:rgb(var(--color-accent-accent))}.folio-choice-check{margin-left:auto;visibility:hidden}.folio-state-choices button[aria-pressed=true] .folio-choice-check{visibility:visible}.folio-bulk-hint{font-size:11px;color:rgb(var(--color-text-tertiary));line-height:1.8;margin:14px 0 28px}.folio-state-filters button{display:flex;justify-content:space-between;padding:8px 10px;font-size:12px;border:1px solid transparent}.folio-state-filters button[aria-pressed=true]{background:rgb(var(--color-bg-tertiary));border-color:var(--color-border-primary)}.folio-state-filters small{color:rgb(var(--color-text-tertiary));font-variant-numeric:tabular-nums}
  .folio-bulk-tools{grid-column:1;grid-row:2;display:flex;flex-wrap:wrap;gap:12px;align-items:center}.folio-bulk-tools label{display:flex;align-items:center;gap:8px;flex:1;min-width:160px;padding:10px 12px;border:1px solid var(--color-border-primary);border-radius:6px;background:rgb(var(--color-bg-secondary))}.folio-bulk-tools label>span{width:18px;height:18px;color:rgb(var(--color-text-tertiary))}.folio-bulk-tools input{min-width:0;width:100%;background:transparent;color:inherit;outline:none;font-size:12px}.folio-selection-tools{display:flex;gap:4px;align-items:center}.folio-selection-tools button{padding:8px;font-size:11px;border:1px solid transparent}.folio-selection-tools button[aria-pressed=true]{background:rgb(var(--color-bg-tertiary));border-color:var(--color-border-primary)}.folio-selection-tools button>span{display:block;width:18px;height:18px}.folio-bulk .bulk-results{grid-column:1;grid-row:3;min-width:0}.folio-bulk-footer{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--color-border-primary);padding:16px 0;gap:16px}.folio-bulk-footer>div{display:flex;gap:16px;align-items:center;flex-wrap:wrap;font-size:13px}.folio-bulk-footer span{font-size:12px;color:rgb(var(--color-text-tertiary))}.folio-bulk-footer .session-bulk-apply{padding:12px 18px;font-size:13px;background:rgb(var(--color-accent-primary));color:#fff;border:1px solid transparent}.folio-bulk-footer .session-bulk-apply:hover:not(:disabled){background:rgb(var(--color-accent-primary-hover))}
  @media(max-width:850px){.folio-bulk{grid-template:auto auto auto minmax(220px,1fr) auto / minmax(0,1fr);padding:20px 16px 0;overflow-y:auto;height:100%;gap:16px}.folio-bulk-heading h1{font-size:23px}.folio-bulk-controls{grid-column:1;grid-row:2;padding:16px;overflow:visible}.folio-state-choices{grid-template-columns:repeat(4,minmax(0,1fr))}.folio-state-choices button{font-size:11px;padding:10px 8px;justify-content:center}.folio-state-choices button>span:first-child,.folio-choice-check{display:none}.folio-state-filters{grid-template-columns:repeat(4,minmax(0,1fr))}.folio-bulk-hint{margin:10px 0 16px}.folio-bulk-tools{grid-row:3}.folio-bulk .bulk-results{grid-row:4;min-height:220px}.folio-bulk-footer{grid-row:5;flex-wrap:wrap}.folio-bulk-footer .session-bulk-apply{width:100%}}
  @media(prefers-reduced-motion:reduce){.folio-bulk button{transition:none}}
</style>
