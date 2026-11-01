<script lang="ts">
  import { onMount } from "svelte";
  import { derived, writable } from "svelte/store";
  import type {
    CollectionElement,
    PlayStatus as PlayStatusType,
  } from "@/lib/types";
  import { PlayStatus } from "@/lib/types";
  import { playStatusFilterKey } from "@/lib/playStatus";
  import {
    commandGetAllElements,
    commandUpdateElementPlayStatus,
  } from "@/lib/command";
  import { bulkEditorSelection } from "@/store/pageSession";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { showInfoToast, showErrorToast } from "@/lib/toast";
  import Button from "@/components/UI/Button.svelte";
  import IconButton from "@/components/UI/IconButton.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import VirtualScroller from "@/components/UI/VirtualScroller.svelte";
  import MasonryLayoutForPlayStatus from "@/components/PlayStatusBulkEditor/MasonryLayoutForPlayStatus.svelte";
  import GameListLayout from "@/components/PlayStatusBulkEditor/GameListLayout.svelte";
  import { localStorageWritable } from "@/lib/utils";
  import { backgroundState } from "@/store/background";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";

  import { query as textQueryStore } from "@/store/query";
  import {
    currentSortOrder,
    currentAttributes,
    toggleAttribute,
  } from "@/store/viewSettings";
  import { matchesAttribute } from "@/components/Sidebar/searchAttributes";
  import { sort as sortElementsOriginal } from "@/components/Sidebar/sort";
  import {
    collectionElementsToOptions as convertElementsToOptionsForFilter,
    type Option as FilterOption,
  } from "@/lib/filter";
  import { useFilter as useTextQueryFilter } from "@/lib/filter";

  import { selectAll, deselectAll, toggleAll } from "@/lib/selection";
  import { theme } from "@/store/theme";
  export let sectioned = false;
  export let journal = false;
  let controlsOpen = window.innerWidth >= 850;

  const noControlBorderClass =
    "!border-transparent !border-opacity-0 hover:!border-transparent hover:!border-opacity-0";

  let allGamesFromApi = writable<CollectionElement[]>([]);
  const selectedGameIdsStore = bulkEditorSelection;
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

  let lastClickedGameId: number | null = null;

  const loadGames = async () => {
    if (isLoading && loadRequestId > 0) return;
    const requestId = ++loadRequestId;
    isLoading = true;
    loadError = "";
    try {
      const games = await commandGetAllElements();
      if (!isDisposed && requestId === loadRequestId) {
        allGamesFromApi.set(games);
        const availableIds = new Set(games.map(game => game.id));
        selectedGameIdsStore.update(ids => new Set([...ids].filter(id => availableIds.has(id))));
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

  const textFilterOptionsForThisPage = derived(
    allGamesFromApi,
    ($allGames): FilterOption<number>[] =>
      convertElementsToOptionsForFilter($allGames),
  );

  const { filtered: textFilteredGameIdOptions } = useTextQueryFilter<number>(
    textQueryStore,
    textFilterOptionsForThisPage,
    () => convertElementsToOptionsForFilter($allGamesFromApi),
  );

  const processedDisplayGames = derived<
    [
      typeof allGamesFromApi,
      typeof textFilteredGameIdOptions,
      typeof currentAttributes,
      typeof currentSortOrder,
    ],
    CollectionElement[]
  >(
    [
      allGamesFromApi,
      textFilteredGameIdOptions,
      currentAttributes,
      currentSortOrder,
    ],
    ([$allGames, $textFilteredIdOpts, $attributeFilters, $sortOrder], set) => {
      let filteredByText = $allGames;
      if ($textFilteredIdOpts.length !== $allGames.length) {
        const textFilteredIdSet = new Set(
          $textFilteredIdOpts.map((opt) => opt.value),
        );
        filteredByText = $allGames.filter((game) =>
          textFilteredIdSet.has(game.id),
        );
      }

      const activeAttributeFilters = $attributeFilters.filter(
        (attr) => attr.enabled,
      );
      let filteredByAttributes = filteredByText;
      if (activeAttributeFilters.length > 0) {
        const activeAttributeKeys = activeAttributeFilters.map(
          (attribute) => attribute.key,
        );
        filteredByAttributes = filteredByText.filter((game) =>
          activeAttributeKeys.every((key) => matchesAttribute(game, key)),
        );
      }

      const sortedGroupedGames = sortElementsOriginal(
        filteredByAttributes,
        $sortOrder,
      );
      const sortedFlatGames = sortedGroupedGames.flatMap(
        (group) => group.elements,
      );

      set(sortedFlatGames);
    },
  );

  const displayGamesWithPreview = derived<
    [
      typeof processedDisplayGames,
      typeof selectedGameIdsStore,
      typeof targetPlayStatusStore,
    ],
    CollectionElement[]
  >(
    [processedDisplayGames, selectedGameIdsStore, targetPlayStatusStore],
    ([$processedGames, $selectedIds, $targetPlayStatus], set) => {
      const games = ($processedGames as CollectionElement[]).map(
        (game: CollectionElement) => {
          if ($selectedIds.has(game.id)) {
            return { ...game, playStatus: $targetPlayStatus };
          }
          return game;
        },
      );
      set(games);
    },
  );

  const toggleGameSelection = (gameId: number) => {
    if (isSaving) return;
    selectedGameIdsStore.update((currentSet) => {
      const newSet = new Set(currentSet);
      if (newSet.has(gameId)) {
        newSet.delete(gameId);
      } else {
        newSet.add(gameId);
      }
      return newSet;
    });
  };

  const handleSelectAll = () => {
    if (isSaving) return;
    selectedGameIdsStore.update((currentSet) =>
      selectAll($processedDisplayGames, currentSet),
    );
  };

  const handleDeselectAll = () => {
    if (isSaving) return;
    selectedGameIdsStore.update((currentSet) =>
      deselectAll($processedDisplayGames, currentSet),
    );
  };

  const handleToggleAll = () => {
    if (isSaving) return;
    selectedGameIdsStore.update((currentSet) =>
      toggleAll($processedDisplayGames, currentSet),
    );
  };

  const handleTargetPlayStatusChange = (newStatus: PlayStatusType) => {
    if (isSaving) return;
    targetPlayStatusStore.set(newStatus);
  };

  const handleBulkUpdate = async () => {
    if (isSaving) return;
    const currentSelectedIds = new Set($selectedGameIdsStore);
    if (currentSelectedIds.size === 0) {
      showInfoToast("一括設定するゲームを選択してください。");
      return;
    }
    const targetPlayStatus = $targetPlayStatusStore;
    isSaving = true;
    saveProgress = 0;
    saveTotal = currentSelectedIds.size;
    let successCount = 0;

    let updateFailed = false;
    try {
      try {
        for (const gameId of currentSelectedIds) {
          if (isDisposed) return;
          await commandUpdateElementPlayStatus(gameId, targetPlayStatus);
          successCount++;
          if (isDisposed) return;
          selectedGameIdsStore.update(ids => new Set([...ids].filter(id => id !== gameId)));
          saveProgress = successCount;
          allGamesFromApi.update((games) => games.map((game) =>
            game.id === gameId ? { ...game, playStatus: targetPlayStatus } : game,
          ));
        }
        showInfoToast(`${successCount}件のゲームのプレイ状況を更新しました。`);
      } catch (error) {
        if (isDisposed) return;
        updateFailed = true;
        reportError("bulk.playStatus.update", error);
        showErrorToast(`プレイ状況の一括更新に失敗しました（${successCount}件は更新済み）。`);
      }

      // 更新済みのDBを逆書込みしない。部分失敗時は実際の状態を再取得する。
      if (updateFailed) {
        try {
          const games = await commandGetAllElements();
          if (isDisposed) return;
          allGamesFromApi.set(games);
        } catch (error) {
          if (isDisposed) return;
          loadError = getFriendlyErrorMessage(error, "更新後のゲームリストの読み込みに失敗しました");
          reportError("bulk.playStatus.refresh", error);
          showErrorToast(loadError);
        }
      }
      if (isDisposed) return;
      try {
        await sidebarCollectionElements.refetch();
      } catch (error) {
        if (isDisposed) return;
        reportError("bulk.playStatus.sidebar.refresh", error);
        showErrorToast(getFriendlyErrorMessage(error, "更新後の一覧再取得に失敗しました"));
      }
    } finally {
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
    activeStyleClasses: string; // 選択時のスタイル (ホバー含む)
    inactiveStyleClasses: string; // 非選択時のスタイル (ホバー含む)
  }[] = [
    {
      label: "未プレイ",
      value: PlayStatus.Unplayed,
      icon: "i-material-symbols-play-circle-outline-rounded",
      activeStyleClasses:
        "bg-gray-400 !hover:bg-gray-300 border-gray-400",
      inactiveStyleClasses:
        "text-text-secondary bg-bg-button hover:bg-bg-button-hover border-border-primary",
    },
    {
      label: "プレイ中",
      value: PlayStatus.Playing,
      icon: "i-material-symbols-pause-circle-outline-rounded",
      activeStyleClasses:
        "bg-blue-500 !hover:bg-blue-400 border-blue-500",
      inactiveStyleClasses:
        "text-text-secondary bg-bg-button hover:bg-bg-button-hover border-border-primary",
    },
    {
      label: "クリア済み",
      value: PlayStatus.Cleared,
      icon: "i-material-symbols-check-circle-outline-rounded",
      activeStyleClasses:
        "bg-green-700 !hover:bg-green-600 border-green-700",
      inactiveStyleClasses:
        "text-text-secondary bg-bg-button hover:bg-bg-button-hover border-border-primary",
    },
    {
      label: "中断",
      value: PlayStatus.Interrupted,
      icon: "i-material-symbols-stop-circle-outline-rounded",
      activeStyleClasses:
        "bg-amber-600 !hover:bg-amber-500 border-amber-600",
      inactiveStyleClasses:
        "text-text-secondary bg-bg-button hover:bg-bg-button-hover border-border-primary",
    },
  ];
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
  <div
    class="flex flex-wrap items-center justify-between gap-4 p-3 md:p-4 rounded-lg bg-bg-secondary sticky top-0 z-10 shadow"
  >
    <div class="flex flex-col gap-4">
      <!-- 表示の絞り込み -->
      <div class="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
        <div
          class="text-body text-text-secondary font-medium whitespace-nowrap min-w-[5rem]"
        >
          表示の絞り込み:
        </div>
        <div class="flex gap-2 flex-wrap">
          {#each playStatusOptions as option (option.value)}
            {@const filterKey = playStatusFilterKey[option.value]}
            {@const isActive = $currentAttributes.find(
              (a) => a.key === filterKey,
            )?.enabled}
            <Button
              text={option.label}
              leftIcon={option.icon}
              variant="normal"
              disabled={isControlDisabled}
              on:click={() => toggleAttribute(filterKey)}
              appendClass={`px-3 py-1 text-sm ${isActive ? "bg-bg-tertiary border-border-button-hover text-text-secondary font-bold" : "text-text-secondary bg-bg-button hover:bg-bg-button-hover border-border-primary"}`}
            />
          {/each}
        </div>
      </div>
      <!-- 目標の状態設定 -->
      <div class="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
        <div
          class="text-body text-text-secondary font-medium whitespace-nowrap min-w-[5rem]"
        >
          目標の状態:
        </div>
        <div class="flex gap-2 flex-wrap">
          {#each playStatusOptions as option (option.value)}
            <Button
              text={option.label}
              leftIcon={option.icon}
              variant={"normal"}
              disabled={isControlDisabled}
              on:click={() => handleTargetPlayStatusChange(option.value)}
              appendClass={`px-3 py-1 text-sm ${$targetPlayStatusStore === option.value ? `${option.activeStyleClasses} ${$theme === "light" ? "text-gray-900" : "text-white"}` : option.inactiveStyleClasses}`}
            />
          {/each}
        </div>
      </div>
    </div>
    <div class="flex items-center gap-2">
      <!-- 選択操作ボタン -->
      <IconButton
        icon="i-material-symbols-done-all-rounded"
        ariaLabel="表示中のすべてを選択"
        disabled={isControlDisabled}
        on:click={handleSelectAll}
        tooltip={{ content: "表示中のすべてを選択" }}
        appendClass={`!text-accent-accent hover:!bg-bg-button-hover ${noControlBorderClass}`}
      />
      <IconButton
        icon="i-material-symbols-remove-done-rounded"
        ariaLabel="表示中の選択をすべて解除"
        disabled={isControlDisabled}
        on:click={handleDeselectAll}
        tooltip={{ content: "表示中の選択をすべて解除" }}
        appendClass={`!text-accent-error hover:!bg-bg-button-hover ${noControlBorderClass}`}
      />
      <IconButton
        icon="i-material-symbols-flip-to-back-outline-rounded"
        ariaLabel="表示中の選択状態を反転"
        disabled={isControlDisabled}
        on:click={handleToggleAll}
        tooltip={{ content: "表示中の選択状態を反転" }}
        appendClass={`!text-accent-warning hover:!bg-bg-button-hover ${noControlBorderClass}`}
      />
      <!-- セパレーター -->
      <div class="w-px h-6 bg-border-primary mx-1"></div>
      <!-- 表示モード切替 -->
      <IconButton
        icon="i-material-symbols-view-module-outline-rounded"
        ariaLabel="タイル表示"
        disabled={isControlDisabled}
        on:click={() => viewModeStore.set("masonry")}
        tooltip={{ content: "タイル表示" }}
        appendClass={`${$viewModeStore === "masonry" ? "!bg-bg-button-hover" : ""} ${noControlBorderClass}`}
      />
      <IconButton
        icon="i-material-symbols-view-list-outline-rounded"
        ariaLabel="リスト表示"
        disabled={isControlDisabled}
        on:click={() => viewModeStore.set("list")}
        tooltip={{ content: "リスト表示" }}
        appendClass={`${$viewModeStore === "list" ? "!bg-bg-button-hover" : ""} ${noControlBorderClass}`}
      />
      <Button
        text={isSaving
          ? `更新中 (${saveProgress}/${saveTotal})`
          : `選択中 (${$selectedGameIdsStore.size}) を設定`}
        leftIcon="i-material-symbols-library-add-check-outline-rounded"
        variant="accent"
        disabled={$selectedGameIdsStore.size === 0 || isControlDisabled}
        on:click={handleBulkUpdate}
        appendClass={`px-3 py-1 text-sm whitespace-nowrap ${noControlBorderClass}`}
      />
    </div>
  </div>
  {/if}
  <div class="bulk-results flex-1 min-h-0 flex flex-col">
  {#if isLoading && $allGamesFromApi.length === 0}
    <div
      class="flex-1 overflow-hidden p-4"
      role="status"
      aria-label="ゲーム一覧を読み込み中"
    >
      <span class="sr-only">読み込み中...</span>
      <div class="grid grid-cols-[repeat(auto-fill,minmax(216px,1fr))] gap-3">
        {#each Array(12) as _}
          <div class="rounded-lg border border-border-primary bg-bg-secondary p-2">
            <Skeleton width="100%" height="13rem" />
            <Skeleton width="82%" height="1rem" className="mt-3" />
            <Skeleton width="48%" height="0.75rem" className="mt-2" />
          </div>
        {/each}
      </div>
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
  {:else if sectioned && $processedDisplayGames.length === 0}
    <div class="session-bulk-empty"><h2>条件に合う作品がありません</h2><p>検索語や表示する状態を変更してください。非表示の作品の選択は保持されています。</p></div>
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
    <div class="flex-1 min-h-0 overflow-hidden">
      {#if $viewModeStore === "masonry"}
        <VirtualScroller
          className="p-4"
          let:setVirtualHeight
          let:contentsWidth
          let:contentsScrollY
          let:containerHeight
          let:contentsScrollTo
        >
          <MasonryLayoutForPlayStatus {sectioned}
            elementsStore={displayGamesWithPreview}
            selectedIdsStore={selectedGameIdsStore}
            previewTargetPlayStatus={$targetPlayStatusStore}
            onToggleSelection={toggleGameSelection}
            disabled={isSaving}
            {setVirtualHeight}
            {contentsScrollY}
            {contentsWidth}
            {containerHeight}
            minItemWidth={216}
            itemGap={12}
            titleAreaHeight={70}
            placeholderAspectRatio={3 / 4}
            tileInternalPadding={8}
          />
        </VirtualScroller>
      {:else if $viewModeStore === "list"}
        <GameListLayout {sectioned}
          elementsStore={displayGamesWithPreview}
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
  {/if}
</div>

<style>
  .folio-bulk{display:grid;grid-template: auto auto minmax(0,1fr) auto / minmax(0,1fr) 236px;gap:20px 28px;padding:28px 32px 0;max-width:1600px;margin:auto;min-width:0;background:rgb(var(--color-bg-primary))}
  .folio-bulk-heading{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:16px}.folio-bulk-heading h1{font-size:26px;letter-spacing:-.04em;font-weight:600}.folio-bulk-heading p{font-size:12px;color:rgb(var(--color-text-tertiary));margin-top:8px}.folio-bulk-heading>span{font-size:12px;color:rgb(var(--color-text-tertiary));white-space:nowrap}
  .folio-bulk-controls{grid-column:2;grid-row:2/4;min-height:0;overflow-y:auto;padding:20px;background:rgb(var(--color-bg-secondary));border:1px solid var(--color-border-primary);border-radius:8px}.folio-bulk-controls legend{font-size:12px;font-weight:600;margin-bottom:14px}.folio-state-choices,.folio-state-filters{display:grid;gap:6px}.folio-bulk button{cursor:pointer;background:transparent;color:inherit;font:inherit;border-radius:5px;transition:background .15s}.folio-bulk button:disabled{opacity:.5;cursor:default}.folio-bulk button:focus-visible,.folio-bulk input:focus-visible{outline:2px solid rgb(var(--color-accent-accent));outline-offset:2px}.folio-bulk button:hover:not(:disabled){background:rgb(var(--color-bg-tertiary))}
  .folio-state-choices button{display:flex;align-items:center;gap:10px;border:1px solid var(--color-border-primary);padding:11px 12px;font-size:13px;text-align:left}.folio-state-choices button>span:first-child{width:18px;height:18px}.folio-state-choices button[aria-pressed=true]{background:rgba(var(--color-accent-primary),.13);border-color:rgb(var(--color-accent-accent));color:rgb(var(--color-accent-accent))}.folio-choice-check{margin-left:auto;visibility:hidden}.folio-state-choices button[aria-pressed=true] .folio-choice-check{visibility:visible}.folio-bulk-hint{font-size:11px;color:rgb(var(--color-text-tertiary));line-height:1.8;margin:14px 0 28px}.folio-state-filters button{display:flex;justify-content:space-between;padding:8px 10px;font-size:12px;border:1px solid transparent}.folio-state-filters button[aria-pressed=true]{background:rgb(var(--color-bg-tertiary));border-color:var(--color-border-primary)}.folio-state-filters small{color:rgb(var(--color-text-tertiary));font-variant-numeric:tabular-nums}
  .folio-bulk-tools{grid-column:1;grid-row:2;display:flex;flex-wrap:wrap;gap:12px;align-items:center}.folio-bulk-tools label{display:flex;align-items:center;gap:8px;flex:1;min-width:160px;padding:10px 12px;border:1px solid var(--color-border-primary);border-radius:6px;background:rgb(var(--color-bg-secondary))}.folio-bulk-tools label>span{width:18px;height:18px;color:rgb(var(--color-text-tertiary))}.folio-bulk-tools input{min-width:0;width:100%;background:transparent;color:inherit;outline:none;font-size:12px}.folio-selection-tools{display:flex;gap:4px;align-items:center}.folio-selection-tools button{padding:8px;font-size:11px;border:1px solid transparent}.folio-selection-tools button[aria-pressed=true]{background:rgb(var(--color-bg-tertiary));border-color:var(--color-border-primary)}.folio-selection-tools button>span{display:block;width:18px;height:18px}.folio-bulk .bulk-results{grid-column:1;grid-row:3;min-width:0}.folio-bulk-footer{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--color-border-primary);padding:16px 0;gap:16px}.folio-bulk-footer>div{display:flex;gap:16px;align-items:center;flex-wrap:wrap;font-size:13px}.folio-bulk-footer span{font-size:12px;color:rgb(var(--color-text-tertiary))}.folio-bulk-footer .session-bulk-apply{padding:12px 18px;font-size:13px;background:rgb(var(--color-accent-primary));color:#fff;border:1px solid transparent}.folio-bulk-footer .session-bulk-apply:hover:not(:disabled){background:rgb(var(--color-accent-primary-hover))}
  @media(max-width:850px){.folio-bulk{grid-template:auto auto auto minmax(220px,1fr) auto / minmax(0,1fr);padding:20px 16px 0;overflow-y:auto;height:100%;gap:16px}.folio-bulk-heading h1{font-size:23px}.folio-bulk-controls{grid-column:1;grid-row:2;padding:16px;overflow:visible}.folio-state-choices{grid-template-columns:repeat(4,minmax(0,1fr))}.folio-state-choices button{font-size:11px;padding:10px 8px;justify-content:center}.folio-state-choices button>span:first-child,.folio-choice-check{display:none}.folio-state-filters{grid-template-columns:repeat(4,minmax(0,1fr))}.folio-bulk-hint{margin:10px 0 16px}.folio-bulk-tools{grid-row:3}.folio-bulk .bulk-results{grid-row:4;min-height:220px}.folio-bulk-footer{grid-row:5;flex-wrap:wrap}.folio-bulk-footer .session-bulk-apply{width:100%}}
  @media(prefers-reduced-motion:reduce){.folio-bulk button{transition:none}}
</style>
