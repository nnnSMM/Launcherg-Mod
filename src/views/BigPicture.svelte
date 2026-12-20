<script lang="ts">
  import { sharpCover } from "@/lib/sharpCover";
  import BrandMark from "@/components/UI/BrandMark.svelte";
  import { onMount, tick } from "svelte";
  import { push } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { dmmShortcutGuideId, launchGame, startingGameIds } from "@/store/startProcessMap";
  import { trackingState } from "@/store/trackingState";
  import { formatLastPlayed, formatPlayTime, localStorageWritable, readLocalStorageJson } from "@/lib/utils";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { BIG_PICTURE_SIZE_KEY, getBigPictureSize, canPlayInBigPicture, createBigPictureSearch, type BigPictureFilter } from "@/lib/bigPicture";
  import { createFullscreenLease } from "@/lib/fullscreenLease";
  import { commandIsMainWindowFullscreen, commandRestoreMainWindowFullscreen, commandSetMainWindowFullscreen } from "@/lib/command";
  import type { CollectionElement } from "@/lib/types";

  const loading = sidebarCollectionElements.loading;
  const collectionError = sidebarCollectionElements.error;
  const sizePreference = localStorageWritable<unknown>(BIG_PICTURE_SIZE_KEY, "large");
  $: displaySize = getBigPictureSize($sizePreference);
  $: displayScale = displaySize === "small" ? .9 : displaySize === "large" ? 1.3 : 1;
  $: displayColumns = displaySize === "small" ? 5 : displaySize === "large" ? 3 : 4;
  const filters: Array<{ value: BigPictureFilter; label: string }> = [
    { value: "installed", label: "遊べるゲーム" },
    { value: "recent", label: "最近プレイ" },
    { value: "liked", label: "お気に入り" },
    { value: "all", label: "すべて" },
  ];
  let filter: BigPictureFilter = "installed";
  let search = "";
  let selectedId: number | null = null;
  const failedImages = new Map<number, string>();
  const placeholder = `${import.meta.env.BASE_URL}images/dummy_thumbnail.svg`;
  let message = "";
  let exiting = false;
  let mounted = false;
  let fullscreenLease: ReturnType<typeof createFullscreenLease> | null = null;
  let mode: HTMLElement;
  let listViewport: HTMLElement;
  let savedListScroll = 0;
  let gridTop = 0;
  let gridColumns = 3;
  let rowStride = 0;
  let viewportHeight = 0;
  const overscan = 2;
  let settingsDialog: HTMLDialogElement;
  let settingsButton: HTMLButtonElement;
  let searchInput: HTMLInputElement;
  let settingsOpen = false;
  let backdropPointerDown = false;

  const openSettings = () => {
    backdropPointerDown = false;
    settingsDialog.showModal();
    settingsOpen = true;
    settingsDialog.querySelector<HTMLButtonElement>('.size-options [aria-pressed="true"]')?.focus();
  };

  const closeSettings = () => {
    backdropPointerDown = false;
    settingsDialog.close();
    settingsOpen = false;
    settingsButton?.focus({ preventScroll: true });
  };

  $: if (settingsOpen && $dmmShortcutGuideId !== null) closeSettings();

  const chooseSize = (value: string) => {
    sizePreference.set(value);
    closeSettings();
  };

  const handleSettingsBackdrop = (event: MouseEvent) => {
    if (backdropPointerDown && event.target === settingsDialog) closeSettings();
    backdropPointerDown = false;
  };

  const resetListScroll = () => {
    savedListScroll = 0;
    if (listViewport) listViewport.scrollTop = 0;
  };

  const changeFilter = (value: BigPictureFilter) => {
    filter = value;
    resetListScroll();
  };

  const clearSearch = () => {
    search = "";
    resetListScroll();
    searchInput?.focus({ preventScroll: true });
  };

  $: searchGames = createBigPictureSearch($sidebarCollectionElements, filter);
  $: games = searchGames(search);
  // Use the actual tile geometry, including the CSS breakpoints and size setting.
  // Slice only when a row boundary changes. The first paint is bounded too.
  $: totalRows = Math.ceil(games.length / gridColumns);
  $: visibleRows = rowStride ? Math.ceil(viewportHeight / rowStride) + 1 : 4;
  $: topRow = rowStride ? Math.max(0, Math.min(
    totalRows - visibleRows, Math.floor((savedListScroll - gridTop) / rowStride),
  )) : 0;
  $: firstRow = Math.max(0, topRow - overscan);
  $: endRow = Math.min(totalRows, topRow + visibleRows + overscan);
  $: firstIndex = firstRow * gridColumns;
  $: visibleGames = games.slice(firstIndex, endRow * gridColumns);
  $: selected = selectedId === null ? null : $sidebarCollectionElements.find((game) => game.id === selectedId) ?? null;
  $: if (listViewport && !selected) retainListFocus(listViewport, visibleGames);
  $: isLaunching = selected !== null && $startingGameIds.has(selected.id);
  $: isRunning = $trackingState?.sessions.some((session) =>
    session.gameId === selectedId && session.phase === "tracking");
  $: continueGame = filter === "installed" && !search.trim()
    ? games.find((game) => game.lastPlayAt) ?? null
    : null;
  $: filterLabel = filters.find((item) => item.value === filter)?.label ?? "ライブラリ";

  const cover = (game: CollectionElement) =>
    game.thumbnail && failedImages.get(game.id) !== game.updatedAt
      ? `${convertFileSrc(game.thumbnail)}?v=${encodeURIComponent(game.updatedAt)}`
      : placeholder;

  const failedCover = (event: Event, game: CollectionElement) => {
    const image = event.currentTarget as HTMLImageElement;
    if (image.getAttribute("src") === placeholder) return;
    failedImages.set(game.id, game.updatedAt);
    image.src = placeholder;
  };

  const selectGame = async (id: number, fromKeyboard: boolean) => {
    savedListScroll = listViewport?.scrollTop ?? 0;
    selectedId = id;
    message = "";
    if (!fromKeyboard) return;
    await tick();
    // Enter の長押しで続けて起動しないよう、見出しから操作を始める。
    if (selectedId === id) mode?.querySelector<HTMLElement>(".detail-info h1")?.focus({ preventScroll: true });
  };

  // Scrolling or a new sort order can remove the focused card. Keep arrow keys in the list.
  function retainListFocus(viewport: HTMLElement, visible: CollectionElement[]) {
    const card = document.activeElement?.closest<HTMLElement>(".game-card");
    if (!card || !viewport.contains(card)) return;
    const id = Number(card.dataset.gameId);
    if (!visible.some(game => game.id === id)) viewport.focus({ preventScroll: true });
  }

  async function focusGame(index: number) {
    const game = games[index];
    if (!game || !listViewport) return;
    const selector = `[data-game-id="${game.id}"] .game-tile`;
    let tile = listViewport.querySelector<HTMLButtonElement>(selector);
    if (!tile && rowStride) {
      savedListScroll = gridTop + Math.floor(index / gridColumns) * rowStride;
      listViewport.scrollTop = savedListScroll;
      await tick();
      if (!mounted || !listViewport) return;
      tile = listViewport.querySelector<HTMLButtonElement>(selector);
    }
    (tile ?? searchInput).focus({ preventScroll: true });
    tile?.scrollIntoView?.({ block: "nearest" });
  }

  const returnToLibrary = async () => {
    const id = selectedId;
    selectedId = null;
    message = "";
    await tick();
    if (!listViewport) return;
    const index = games.findIndex(game => game.id === id);
    if (index < 0) searchInput.focus({ preventScroll: true });
    else await focusGame(index);
  };

  const restoreListScroll = (node: HTMLElement) => {
    node.scrollTop = savedListScroll;
  };

  function measureGrid(grid: HTMLElement) {
    const viewport = grid.parentElement!;
    let disposed = false;
    const measure = () => {
      if (disposed) return;
      const height = grid.firstElementChild?.getBoundingClientRect().height;
      if (!height) return;
      const style = getComputedStyle(grid);
      const columns = Number(style.getPropertyValue("--game-columns")) || displayColumns;
      const stride = height + (parseFloat(style.rowGap) || 0);
      const top = grid.offsetTop;
      if (rowStride && savedListScroll > gridTop && (rowStride !== stride || gridColumns !== columns)) {
        const oldRow = (savedListScroll - gridTop) / rowStride;
        const row = Math.floor(Math.floor(oldRow) * gridColumns / columns);
        savedListScroll = top + (row + oldRow % 1) * stride;
        void tick().then(() => { if (!disposed) viewport.scrollTop = savedListScroll; });
      }
      gridTop = top;
      gridColumns = columns;
      rowStride = stride;
      viewportHeight = viewport.clientHeight;
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(viewport);
    observer?.observe(grid);
    void tick().then(measure);
    return { destroy() { disposed = true; observer?.disconnect(); } };
  }

  const scrollLibrary = (direction: number) => {
    listViewport?.scrollBy({ top: direction * Math.max(72, listViewport.clientHeight - 72), behavior: "auto" });
  };

  const retry = () => {
    void sidebarCollectionElements.refetch().catch((error) => reportError("bigPicture.library.retry", error));
  };

  const play = async (game: CollectionElement | null = selected) => {
    if (!game || !canPlayInBigPicture(game) || $startingGameIds.has(game.id)) return;
    const selectionAtLaunch = selectedId;
    message = "";
    const adminSettings = readLocalStorageJson<Record<number, boolean>>("play-admin-cache", {});
    try {
      await launchGame(game.id, adminSettings?.[game.id] === true);
    } catch (error) {
      reportError("bigPicture.game.play", error);
      if (!mounted || selectedId !== selectionAtLaunch) return;
      message = getFriendlyErrorMessage(error, "ゲームの起動に失敗しました");
    }
  };

  const exitMode = async () => {
    if (exiting) return;
    exiting = true;
    try {
      await fullscreenLease?.release();
      if (mounted) await push(__PUBLIC_DEMO_BUILD__ ? "/demo" : "/");
    } catch (error) {
      reportError("bigPicture.exit", error);
      if (mounted) {
        message = "通常画面に戻れませんでした。もう一度お試しください。";
      }
    } finally {
      if (mounted) exiting = false;
    }
  };

  const arrowTarget = (target: HTMLElement, key: string) => {
    if (target.matches(".detail-info h1, .play-button, .back-button")) {
      if (key === "ArrowUp") return mode.querySelector(".back-button");
      if (key === "ArrowDown") return mode.querySelector(".play-button:enabled");
      return null;
    }
    if (target.matches(".size-options button, .library-toolbar nav button")) {
      if (key === "ArrowLeft") return target.previousElementSibling;
      if (key === "ArrowRight") return target.nextElementSibling;
      if (settingsOpen) return null;
    }
    if (target === searchInput || target.matches(".library-toolbar nav button")) {
      return key === "ArrowDown" && games.length ? 0 : null;
    }
    if (target === listViewport && games.length) {
      const row = rowStride ? Math.max(0, Math.ceil((listViewport.scrollTop - gridTop) / rowStride)) : 0;
      return Math.min(row * gridColumns, games.length - 1);
    }
    const card = target.closest(".game-card");
    const grid = card?.parentElement;
    if (!card || !grid) return null;
    const columns = Number(getComputedStyle(grid).getPropertyValue("--game-columns")) || displayColumns;
    const index = Number(card.getAttribute("data-game-index"));
    let next = index;
    if (key === "ArrowLeft" && index % columns > 0) next--;
    if (key === "ArrowRight" && index % columns < columns - 1) next++;
    if (key === "ArrowUp") next -= columns;
    if (key === "ArrowDown" && index - index % columns + columns < games.length) {
      next = Math.min(index + columns, games.length - 1);
    }
    return next < 0 ? searchInput : Math.min(next, games.length - 1);
  };

  const handleKey = (event: KeyboardEvent) => {
    if ($dmmShortcutGuideId !== null || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key.startsWith("Arrow") && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      && event.target instanceof HTMLElement && mode.contains(event.target)) {
      const next = arrowTarget(event.target, event.key);
      if (typeof next === "number") {
        event.preventDefault();
        void focusGame(next);
      } else if (next instanceof HTMLElement) {
        event.preventDefault();
        next.focus();
      }
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (event.repeat) return;
    if (settingsOpen) closeSettings();
    else if (selectedId !== null) returnToLibrary();
    else if (search) clearSearch();
    else void exitMode();
  };

  onMount(() => {
    mounted = true;
    void sidebarCollectionElements.load().catch((error) => reportError("bigPicture.library.load", error));
    const disposeCollectionListener = manageAsyncCleanup(
      listen<number>("collection-element-updated", () => {
        if (mounted) void sidebarCollectionElements.refetch().catch((error) => reportError("bigPicture.library.updated", error));
      }),
      (error) => reportError("bigPicture.library.listen", error),
    );
    if ("__TAURI_INTERNALS__" in window) {
      fullscreenLease = createFullscreenLease({
        isFullscreen: commandIsMainWindowFullscreen,
        setFullscreen: commandSetMainWindowFullscreen,
        restore: commandRestoreMainWindowFullscreen,
      });
      void fullscreenLease.ready.catch((error) => {
        reportError("bigPicture.fullscreen.enter", error);
        if (mounted) {
          message = "全画面に切り替えられませんでした。このウィンドウのまま操作できます。";
        }
      });
    }
    return () => {
      mounted = false;
      disposeCollectionListener();
      void fullscreenLease?.release().catch((error) => reportError("bigPicture.fullscreen.restore", error));
    };
  });
</script>

<svelte:window on:keydown={handleKey} />

<section bind:this={mode} class="big-picture" aria-label="ビッグピクチャーモード" style={`--ui-scale: ${displayScale}; --game-columns: ${displayColumns};`}>
  <header class="mode-header">
    {#if selected}<button type="button" class="back-button" on:click={returnToLibrary}><span class="i-material-symbols-arrow-back-rounded" aria-hidden="true" />ゲーム一覧へ</button>{:else}<div class="brand"><BrandMark /><span class="brand-name">Launcherg</span></div>{/if}
    <div class="header-actions">
      <button type="button" class="settings-button" bind:this={settingsButton} aria-label="表示設定" aria-haspopup="dialog" aria-expanded={settingsOpen} on:click={openSettings}><span class="i-material-symbols-settings-outline-rounded" aria-hidden="true" /></button>
      <button class="exit-button" type="button" aria-label={exiting ? "切り替え中…" : "通常画面へ"} on:click={() => void exitMode()} disabled={exiting}><span class="i-material-symbols-desktop-windows-outline-rounded" aria-hidden="true" /><span class="exit-label">{exiting ? "切り替え中…" : "通常画面へ"}</span></button>
    </div>
  </header>

  <dialog class="settings-dialog" bind:this={settingsDialog} aria-labelledby="display-settings-title" on:pointerdown={(event) => { backdropPointerDown = event.target === settingsDialog; }} on:click={handleSettingsBackdrop} on:keydown={(event) => { if (event.key === "Escape") { event.stopPropagation(); handleKey(event); } }} on:cancel|preventDefault={closeSettings} on:close={() => { settingsOpen = false; }}>
    <div class="options-panel">
      <div class="options-header"><h2 id="display-settings-title">表示サイズ</h2><button type="button" class="close-settings" aria-label="表示設定を閉じる" on:click={closeSettings}><span class="i-material-symbols-close-rounded" aria-hidden="true" /></button></div>
      <div class="size-options" role="group" aria-label="表示サイズ">{#each [{ value: "small", label: "小さめ" }, { value: "standard", label: "標準" }, { value: "large", label: "大きめ" }] as size}<button type="button" class:active={displaySize === size.value} aria-pressed={displaySize === size.value} on:click={() => chooseSize(size.value)}>{size.label}</button>{/each}</div>
    </div>
  </dialog>

  {#if message}
    <div class="notice error" role="alert">{message}</div>
  {/if}
  {#if $collectionError}
    <div class="notice error" role="alert"><span>{$collectionError}</span><button type="button" on:click={retry} disabled={$loading}>再読み込み</button></div>
  {/if}

  {#if selected}
    <div class="game-detail">
      <img class="detail-backdrop" src={cover(selected)} alt="" aria-hidden="true" on:error={(e) => { if (selected) failedCover(e, selected); }} />
      <div class="detail-body">
        <div class="detail-cover"><img use:sharpCover={selected} src={cover(selected)} alt={selected.gamename} on:error={(e) => { if (selected) failedCover(e, selected); }} /></div>
        <div class="detail-info">
          <p class="brand-label">{selected.brandname || "ライブラリ"}</p>
          <h1 tabindex="-1">{selected.gamename}</h1>
          <div class="game-stats"><span>プレイ時間 <strong>{formatPlayTime(selected.totalPlayTimeSeconds)}</strong></span>{#if selected.lastPlayAt}<span>最終プレイ <strong>{formatLastPlayed(selected.lastPlayAt)}</strong></span>{/if}</div>
          <button type="button" class="play-button" disabled={!canPlayInBigPicture(selected) || isLaunching} on:click={() => void play()}><span class={isLaunching ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-play-arrow-rounded"} aria-hidden="true" />{isLaunching ? "起動中…" : isRunning ? "ゲームに戻る" : "プレイ"}</button>
          {#if !canPlayInBigPicture(selected)}<p class="detail-hint">起動先が未登録です。通常画面で実行ファイルを設定してください。</p>{/if}
        </div>
      </div>
    </div>
  {:else}
    <div class="library-toolbar">
      <nav aria-label="ゲームの絞り込み">{#each filters as item}<button type="button" class:active={filter === item.value} aria-pressed={filter === item.value} on:click={() => changeFilter(item.value)}>{item.label}</button>{/each}</nav>
      <div class="search"><span class="i-material-symbols-search-rounded" aria-hidden="true" /><input type="search" aria-label="ゲームを検索" placeholder="ゲームを検索" bind:this={searchInput} bind:value={search} on:input={resetListScroll} />{#if search}<button type="button" class="clear-search" aria-label="検索をクリア" on:click={clearSearch}><span class="i-material-symbols-close-rounded" aria-hidden="true" /></button>{/if}</div>
    </div>
    <div class="library-frame">
    <div class="library-viewport" tabindex="-1" bind:this={listViewport} use:restoreListScroll
      on:scroll={() => savedListScroll = listViewport.scrollTop}>
      <div class="library-heading"><h2>{search.trim() ? "検索結果" : filterLabel}</h2><span>{games.length}作品</span></div>
      {#if $loading && $sidebarCollectionElements.length === 0}
        <div class="empty-state" role="status"><span class="i-material-symbols-progress-activity animate-spin" aria-hidden="true" /><h2>ゲームを読み込み中…</h2></div>
      {:else if games.length === 0}
        <div class="empty-state"><span class="i-material-symbols-videogame-asset-outline-rounded" aria-hidden="true" /><h2>{search ? "ゲームが見つかりません" : "表示できるゲームがありません"}</h2>{#if search}<button type="button" on:click={clearSearch}>検索をクリア</button>{:else if filter !== "all"}<button type="button" on:click={() => changeFilter("all")}>すべてのゲームを見る</button>{:else}<button type="button" on:click={() => void exitMode()}>通常画面へ</button>{/if}</div>
      {:else}
        <div class="game-grid" use:measureGrid
          style:padding-top={firstRow * rowStride + "px"}
          style:padding-bottom={(totalRows - endRow) * rowStride + "px"}>
          {#each visibleGames as game, i (game.id)}
            <div class="game-card" data-game-id={game.id} data-game-index={firstIndex + i}>
              <button type="button" class="game-tile" aria-label={`${game.gamename}のプレイ画面を開く`}
                on:click={(event) => selectGame(game.id, event.detail === 0)}>
                <div class="tile-cover">
                  {#if continueGame?.id === game.id}<span class="resume-badge">つづきから</span>{/if}
                  <img use:sharpCover={game} src={cover(game)} alt="" loading="lazy" decoding="async" on:error={(e) => failedCover(e, game)} />
                  {#if game.likeAt}<span class="liked-badge i-material-symbols-favorite-rounded" aria-label="お気に入り" />{/if}
                  {#if !canPlayInBigPicture(game)}<span class="unavailable-badge">起動先未登録</span>{/if}
                </div>
                <div class="tile-info">
                  <h2>{game.gamename}</h2>
                  <span class="tile-meta">{game.lastPlayAt ? `${formatLastPlayed(game.lastPlayAt)}にプレイ` : "まだ遊んでいない作品"}</span>
                </div>
              </button>
              {#if canPlayInBigPicture(game)}
                <button type="button" class="tile-play" aria-label={`${game.gamename}をプレイ`}
                  disabled={$startingGameIds.has(game.id)} on:click={() => void play(game)}>
                  <span class={$startingGameIds.has(game.id) ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-play-arrow-rounded"} aria-hidden="true" />
                </button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
    <nav class="scroll-controls" aria-label="作品一覧をスクロール"><button type="button" aria-label="前の作品へスクロール" on:click={() => scrollLibrary(-1)}><span class="i-material-symbols-keyboard-arrow-up-rounded" aria-hidden="true" /></button><button type="button" aria-label="次の作品へスクロール" on:click={() => scrollLibrary(1)}><span class="i-material-symbols-keyboard-arrow-down-rounded" aria-hidden="true" /></button></nav>
    </div>
  {/if}
</section>

<style>
  .big-picture {
    --touch-size: calc(clamp(60px, 4.7vw, 210px) * var(--ui-scale));
    --space: clamp(24px, 2.5vw, 96px);
    --bp-active: #3c4654;
    --bp-page: #13151a;
    --bp-header: #1b1e24;
    --bp-button: #282c35;
    --bp-hover: #414c59;
    --bp-strong-hover: #526174;
    --bp-border: #414650;
    --bp-dialog-border: #667384;
    --bp-dialog: #252c35;
    --bp-backdrop: #0d1117cc;
    --bp-selection: #293c60;
    --bp-nav-hover: #303a48;
    --bp-search: #252d37;
    --bp-search-border: #414650;
    --bp-launch-border: #a6beff;
    --bp-launch-bg: #273e6ceb;
    --bp-launch-text: #ffffff;
    --bp-launch-hover: #4364a9;
    --bp-badge-text: #e4ecff;
    --bp-tile: #1b1e24;
    --bp-tile-hover: #303b4a;
    --bp-cover: #282c35;
    --bp-unavailable: #13151aec;
    --bp-notice: #293b58;
    --bp-gradient: #13151acc;
    --bp-gradient-clear: #13151a22;
    --bp-back: #282c35e8;
    --bp-eyebrow: #c8d6ed;
    --bp-action-ink: #101f3b;
    --bp-action-hover: #adc5ff;
    --bp-settings-hover: #414c59;
    --ink: #f0f3f6;
    --muted: #b9c3cf;
    --accent: #8ab4ff;
    height: 100%; display: flex; flex-direction: column; overflow: hidden;
    color: var(--ink); background: var(--bp-page);
    font-family: "Yu Gothic UI", "Meiryo", system-ui, sans-serif;
    font-size: calc(clamp(22px, 1.8vw, 70px) * var(--ui-scale));
  }
  :global(html[data-theme="light"]) .big-picture {
    --bp-settings-hover: #d8e0ea;
    --bp-active: #dde5ef;
    --bp-page: #f6f8fa;
    --bp-header: #ffffff;
    --bp-button: #eaeef2;
    --bp-hover: #d8e0ea;
    --bp-strong-hover: #c8d4e4;
    --bp-border: #adb8c5;
    --bp-dialog-border: #9ba9b8;
    --bp-dialog: #ffffff;
    --bp-backdrop: #24304288;
    --bp-selection: #dbe7ff;
    --bp-nav-hover: #e5ecf5;
    --bp-search: #ffffff;
    --bp-search-border: #adb8c5;
    --bp-launch-border: #2456bd;
    --bp-launch-bg: #dbe7ff;
    --bp-launch-text: #152c5e;
    --bp-launch-hover: #c9dcff;
    --bp-badge-text: #1b3470;
    --bp-tile: #ffffff;
    --bp-tile-hover: #e5ecf5;
    --bp-cover: #eaeef2;
    --bp-unavailable: #f6f8faec;
    --bp-notice: #e3ecfc;
    --bp-gradient: #f6f8facc;
    --bp-gradient-clear: #f6f8fa22;
    --bp-back: #eaeef2e8;
    --bp-eyebrow: #47576a;
    --bp-action-ink: #ffffff;
    --bp-action-hover: #194ca9;
    --ink: #24292f;
    --muted: #505864;
    --accent: #255ac7;
  }
  .big-picture :global(button), .big-picture :global(input) { font: inherit; }
  .big-picture :global(button) { cursor: pointer; touch-action: manipulation; }
  .big-picture :global(button:disabled) { cursor: default; opacity: .5; }
  .big-picture :global(button:focus-visible), .big-picture :global(input:focus-visible) { outline: 3px solid var(--accent) !important; outline-offset: 4px; }
  .big-picture :global(button:active:not(:disabled)) { background-color: var(--bp-active); }
  .mode-header { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 6px var(--space); background: var(--bp-header); flex-shrink: 0; z-index: 3; }
  .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .brand :global(svg) { font-size: 1.25em; color: var(--accent); }
  .brand-name { font-size: 1.05em; font-weight: 700; letter-spacing: -.035em; }
  .header-actions { display: flex; align-items: center; gap: 12px; }
  .settings-button { display: flex; align-items: center; justify-content: center; min-height: var(--touch-size); width: var(--touch-size); padding: 0; color: var(--muted); background: transparent; border: 0; border-radius: 8px; }
  .settings-button:hover, .settings-button[aria-expanded="true"] { background: var(--bp-settings-hover); color: var(--ink); }
  .settings-button > span { width: 1.35em; height: 1.35em; }
  .settings-dialog { margin: auto; padding: 0; width: min(600px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; color: var(--ink); font: inherit; border: 1px solid var(--bp-dialog-border); border-radius: 16px; background: var(--bp-dialog); box-shadow: 0 24px 64px #0008; }
  .settings-dialog::backdrop { background: var(--bp-backdrop); }
  .options-panel { padding: 20px; }
  .options-header { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 16px; }
  .options-header h2 { color: var(--ink); font-size: 1em; margin: 0; font-weight: 600; }
  .close-settings { display: flex; align-items: center; justify-content: center; min-width: var(--touch-size); min-height: var(--touch-size); padding: 0; border: 0; border-radius: 8px; color: var(--ink); background: var(--bp-button); }
  .close-settings span { width: 1.35em; height: 1.35em; }
  .size-options { display: flex; gap: 8px; }
  .size-options button { flex: 1; min-height: var(--touch-size); padding: 0 8px; border: 1px solid var(--bp-border); border-radius: 6px; color: var(--ink); background: var(--bp-button); font-size: .75em !important; }
  .size-options button.active { background: var(--accent); color: var(--bp-action-ink); border-color: var(--accent); }
  .exit-button, .back-button, .empty-state button, .notice button { min-height: var(--touch-size); padding: 0 22px; display: inline-flex; align-items: center; justify-content: center; gap: 12px; border: 1px solid var(--bp-border); border-radius: 8px; color: var(--ink); background: var(--bp-button); }
  .exit-button { font-size: .85em !important; }
  .exit-button:hover, .back-button:hover, .empty-state button:hover { background: var(--bp-hover); }
  .exit-button > span:first-child, .back-button span { width: 1.3em; height: 1.3em; }
  .library-toolbar { padding: 8px var(--space); display: flex; align-items: center; gap: 18px; justify-content: space-between; background: var(--bp-page); flex-shrink: 0; }
  .library-toolbar nav { display: flex; min-width: 0; overflow-x: auto; gap: 4px; }
  .library-toolbar nav button { min-height: var(--touch-size); padding: 0 clamp(14px, 1.4vw, 28px); border: 0; border-bottom: 3px solid transparent; background: transparent; color: var(--muted); white-space: nowrap; font-size: .9em !important; }
  .library-toolbar nav button.active { color: var(--accent); border-bottom-color: var(--accent); }
  .library-toolbar nav button:focus-visible { outline-offset: -4px; }
  .library-toolbar nav button:hover { color: var(--ink); background: var(--bp-nav-hover); }
  .search { display: flex; align-items: center; gap: 10px; min-height: var(--touch-size); width: clamp(260px, 25vw, 460px); min-width: 0; background: var(--bp-search); border: 1px solid var(--bp-search-border); border-radius: 8px; padding: 0 18px; }
  .search span { width: 1.25em; height: 1.25em; color: var(--muted); flex-shrink: 0; }
  .search input { min-width: 0; width: 100%; border: 0; background: transparent; color: var(--ink); font-size: .8em !important; height: var(--touch-size); }
  .search input::placeholder { color: var(--muted); }
  .search input::-webkit-search-cancel-button { -webkit-appearance: none; }
  .clear-search { display: flex; align-items: center; justify-content: center; flex-shrink: 0; min-width: var(--touch-size); height: var(--touch-size); border: 0; padding: 0; border-radius: 6px; background: transparent; }
  .clear-search:hover { background: var(--bp-hover); }
  .clear-search span { width: 1.1em; height: 1.1em; }
  .library-frame { position: relative; flex: 1; min-height: 0; }
  .library-viewport { height: 100%; overflow: auto; overscroll-behavior: contain; scroll-padding-block: 8px; padding: 8px calc(var(--touch-size) + 24px) 24px var(--space); scrollbar-width: none; }
  .scroll-controls { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); display: flex; flex-direction: column; gap: 16px; }
  .scroll-controls button { display: flex; align-items: center; justify-content: center; width: var(--touch-size); height: var(--touch-size); padding: 0; border: 1px solid var(--bp-border); border-radius: 8px; color: var(--ink); background: var(--bp-button); }
  .scroll-controls button:hover { background: var(--bp-strong-hover); }
  .scroll-controls span { width: 1.8em; height: 1.8em; }
  .library-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 20px; padding: 12px 0 8px; }
  .library-heading h2 { font-size: .85em; font-weight: 600; margin: 0; }
  .library-heading > span { color: var(--muted); font-size: .7em; }
  .library-viewport { position: relative; overflow-anchor: none; }
  .game-grid { display: grid; grid-template-columns: repeat(var(--game-columns), minmax(0, 1fr)); gap: clamp(16px, 1.6vw, 30px); }
  .game-card { position: relative; min-width: 0; }
  .game-card .game-tile { display: flex; flex-direction: column; align-items: stretch; width: 100%; height: 100%; }
  .tile-play { position: absolute; top: 12px; right: 12px; display: flex; align-items: center; justify-content: center; width: var(--touch-size); height: var(--touch-size); border: 1px solid #ffffff59; border-radius: 50%; background: #10141dd9; color: white; }
  .tile-play:hover:not(:disabled) { background: #3369dc; }
  :global(html[data-theme="light"]) .tile-play { background: var(--bp-header); border-color: var(--bp-border); color: var(--accent); }
  :global(html[data-theme="light"]) .tile-play:hover:not(:disabled) { background: var(--bp-launch-hover); border-color: var(--accent); }
  .tile-play span { width: 1.7em; height: 1.7em; }
  .resume-badge { position: absolute; top: 14px; left: 12px; z-index: 1; padding: 5px 10px; border-radius: 4px; background: var(--bp-launch-bg); font-size: .62em; color: var(--bp-badge-text); max-width: calc(100% - var(--touch-size) - 36px); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .game-tile { padding: 0; text-align: left; border: 2px solid transparent; border-radius: 13px; background: var(--bp-tile); color: inherit; min-width: 0; overflow: hidden; }
  .game-tile:hover, .game-tile:focus-visible { border-color: var(--accent); background: var(--bp-tile-hover); }
  .tile-cover { aspect-ratio: 16 / 9; position: relative; background: var(--bp-cover); overflow: hidden; }
  .tile-cover img { width: 100%; height: 100%; object-fit: cover; }
  .liked-badge { position: absolute; right: 12px; bottom: 12px; width: 26px; height: 26px; color: #ffb6cc; filter: drop-shadow(0 2px 4px #000c); }
  :global(html[data-theme="light"]) .liked-badge { color: rgb(var(--color-accent-error)); filter: drop-shadow(0 0 2px white); }
  .unavailable-badge { position: absolute; bottom: 10px; left: 10px; padding: 5px 10px; border-radius: 4px; background: var(--bp-unavailable); font-size: .65em; }
  .tile-info { padding: 12px 14px 14px; overflow-wrap: anywhere; }
  .tile-info h2 { font-size: .88em; line-height: 1.35; font-weight: 600; margin: 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.7em; }
  .tile-meta { display: block; color: var(--muted); font-size: .62em; margin-top: 4px; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
  .notice { margin: 10px var(--space) 0; padding: 12px 18px; border-left: 4px solid var(--accent); background: var(--bp-notice); display: flex; justify-content: space-between; align-items: center; gap: 16px; font-size: .8em; flex-shrink: 0; }
  .notice.error { color: #ffd8d8; border-color: #ff9a9a; background: #3c2932; overflow-wrap: anywhere; flex-wrap: wrap; max-height: 30vh; overflow: auto; }
  :global(html[data-theme="light"]) .notice.error { color: #84242e; border-color: #cf485a; background: #fff0f1; }
  .notice button { white-space: nowrap; }
  .empty-state { min-height: 220px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 14px; padding: 30px; }
  .empty-state > span { width: 64px; height: 64px; color: var(--muted); }
  .empty-state h2 { margin: 0; font-size: 1.15em; }
  .game-detail { position: relative; isolation: isolate; flex: 1; min-height: 0; overflow: auto; padding: 20px var(--space) var(--space); }
  .detail-backdrop { position: absolute; inset: 0 0 auto; width: 100%; height: 100%; object-fit: cover; opacity: .08; z-index: -2; }
  .game-detail::before { content: ""; position: absolute; inset: 0; z-index: -1; background: linear-gradient(0deg, var(--bp-page) 0%, var(--bp-gradient) 45%, var(--bp-gradient-clear) 100%); }
  .back-button { background: var(--bp-back); }
  .detail-body { min-height: 100%; display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); gap: clamp(28px, 4vw, 80px); align-items: center; }
  .detail-cover { aspect-ratio: 16 / 10; border-radius: 10px; overflow: hidden; background: var(--bp-cover); box-shadow: 0 16px 48px #0005; }
  .detail-cover img { width: 100%; height: 100%; object-fit: cover; }
  .detail-info { min-width: 0; overflow-wrap: anywhere; }
  .brand-label { margin: 0 0 10px; color: var(--bp-eyebrow); font-size: .8em; }
  .detail-info h1 { margin: 0; font-size: calc(clamp(30px, 2.7vw, 104px) * var(--ui-scale)); line-height: 1.3; letter-spacing: -.035em; overflow-wrap: anywhere; font-weight: 700; }
  .game-stats { display: flex; flex-wrap: wrap; gap: 32px; margin: 24px 0; color: var(--muted); font-size: .76em; }
  .game-stats strong { display: block; margin-top: 5px; color: var(--ink); font-size: 1.1em; font-weight: 500; }
  .play-button { display: flex; align-items: center; justify-content: center; gap: 16px; width: 100%; min-height: calc(clamp(102px, 8vw, 310px) * var(--ui-scale)); background: var(--accent); color: var(--bp-action-ink); border: 0; border-radius: 8px; font-weight: 700 !important; font-size: 1.35em !important; }
  .play-button span { width: 1.25em; height: 1.25em; }
  .play-button:hover:not(:disabled) { background: var(--bp-action-hover); }
  .detail-hint { color: var(--muted); font-size: .7em; margin: 14px 0 0; line-height: 1.6; }
  @media (min-width: 1700px) { .tile-info { padding: 20px; } }
  @media (min-width: 651px) and (max-width: 950px) {
    .library-toolbar { gap: 10px; }
    .library-toolbar nav button { font-size: min(.9em, 19px) !important; padding: 0 9px; }
    .search { width: 30%; padding: 0 10px; gap: 6px; }
    .search > span { display: none; }
  }
  @media (min-width: 651px) and (max-width: 850px) {
    .game-grid { --game-columns: 3; }
  }
  @media (max-width: 650px) {
    .big-picture { --touch-size: max(44px, calc(48px * var(--ui-scale))); --space: 14px; font-size: calc(16px * var(--ui-scale)); }
    .mode-header { gap: 8px; padding: 4px var(--space); }
    .brand :global(svg) { font-size: 20px; }
    .brand { gap: 6px; }
    .header-actions { gap: 8px; }
    .exit-button { width: var(--touch-size); padding: 0; }
    .exit-label { display: none; }
    .library-toolbar { gap: 8px; padding: 4px var(--space); }
    .library-toolbar nav { flex: 1; min-width: 0; overflow-x: auto; }
    .library-toolbar nav button { flex-shrink: 0; padding: 0 10px; }
    .search { width: 36%; padding: 0 8px; gap: 4px; }
    .search > span { display: none; }
    .library-heading { display: none; }
    .game-grid { --game-columns: 2; }
    .tile-play { top: 8px; right: 8px; }
    .tile-meta { font-size: 12px; }
    .detail-body { grid-template-columns: minmax(0, 1fr); }
    .detail-cover { max-height: 260px; }
  }
  @media (max-width: 480px) {
    .back-button { padding: 0 8px; gap: 4px; font-size: .85em !important; }
    .library-toolbar { flex-direction: column; align-items: stretch; }
    .library-toolbar nav { flex: none; }
    .search { width: 100%; }
  }
  @media (max-width: 400px) {
    .game-grid { --game-columns: 1; }
  }
</style>
