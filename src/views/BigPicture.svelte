<script lang="ts">
  import { onMount } from "svelte";
  import { push } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { listen } from "@tauri-apps/api/event";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { launchGame, startingGameIds } from "@/store/startProcessMap";
  import { formatLastPlayed, formatPlayTime, localStorageWritable, readLocalStorageJson } from "@/lib/utils";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { BIG_PICTURE_STARTUP_KEY, canPlayInBigPicture, getBigPictureGames, type BigPictureFilter } from "@/lib/bigPicture";
  import { createFullscreenLease } from "@/lib/fullscreenLease";
  import type { CollectionElement } from "@/lib/types";
  import Icon from "/icon.png";

  const loading = sidebarCollectionElements.loading;
  const collectionError = sidebarCollectionElements.error;
  const startupPreference = localStorageWritable(BIG_PICTURE_STARTUP_KEY, false);
  const filters: Array<{ value: BigPictureFilter; label: string }> = [
    { value: "installed", label: "遊べるゲーム" },
    { value: "recent", label: "最近プレイ" },
    { value: "liked", label: "お気に入り" },
    { value: "all", label: "すべて" },
  ];
  let filter: BigPictureFilter = "installed";
  let search = "";
  let selectedId: number | null = null;
  let failedImages = new Set<number>();
  let message = "";
  let messageIsError = false;
  let exiting = false;
  let mounted = false;
  let fullscreenLease: ReturnType<typeof createFullscreenLease> | null = null;
  let listViewport: HTMLElement;
  let savedListScroll = 0;

  $: games = getBigPictureGames($sidebarCollectionElements, filter, search);
  $: selected = selectedId === null ? null : $sidebarCollectionElements.find((game) => game.id === selectedId) ?? null;
  $: isLaunching = selected !== null && $startingGameIds.has(selected.id);
  $: continueGame = filter === "installed" && !search.trim()
    ? games.find((game) => game.lastPlayAt) ?? null
    : null;
  $: filterLabel = filters.find((item) => item.value === filter)?.label ?? "ライブラリ";

  const cover = (game: CollectionElement) =>
    game.thumbnail && !failedImages.has(game.id)
      ? `${convertFileSrc(game.thumbnail)}?v=${encodeURIComponent(game.updatedAt)}`
      : `${import.meta.env.BASE_URL}images/dummy_thumbnail.svg`;

  const failedCover = (id: number) => {
    if (!failedImages.has(id)) failedImages = new Set([...failedImages, id]);
  };

  const selectGame = (id: number) => {
    savedListScroll = listViewport?.scrollTop ?? 0;
    selectedId = id;
    message = "";
    messageIsError = false;
  };

  const returnToLibrary = () => {
    selectedId = null;
    message = "";
    messageIsError = false;
  };

  const restoreListScroll = (node: HTMLElement) => {
    node.scrollTop = savedListScroll;
  };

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
    messageIsError = false;
    const adminSettings = readLocalStorageJson<Record<number, boolean>>("play-admin-cache", {});
    try {
      // The native play_game command returns unit (null) on successful startup.
      await launchGame(game.id, adminSettings?.[game.id] === true);
      if (!mounted || selectedId !== selectionAtLaunch) return;
      message = "起動しました";
    } catch (error) {
      reportError("bigPicture.game.play", error);
      if (!mounted || selectedId !== selectionAtLaunch) return;
      message = getFriendlyErrorMessage(error, "ゲームの起動に失敗しました");
      messageIsError = true;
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
        messageIsError = true;
      }
    } finally {
      if (mounted) exiting = false;
    }
  };

  const handleKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (selectedId !== null) returnToLibrary();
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
      fullscreenLease = createFullscreenLease(getCurrentWindow());
      void fullscreenLease.ready.catch((error) => {
        reportError("bigPicture.fullscreen.enter", error);
        if (mounted) {
          message = "全画面に切り替えられませんでした。このウィンドウのまま操作できます。";
          messageIsError = true;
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

<section class="big-picture" aria-label="ビッグピクチャーモード">
  <header class="mode-header">
    <div class="brand"><img src={Icon} alt="" /><span class="brand-name">Launcherg</span><span class="mode-name">ビッグピクチャー</span></div>
    <div class="header-actions">
      <details class="mode-options"><summary><span class="i-material-symbols-settings-outline-rounded" aria-hidden="true" />表示設定</summary><div class="options-panel"><label class="startup-toggle"><input type="checkbox" checked={$startupPreference === true} on:change={(event) => startupPreference.set(event.currentTarget.checked)} /><span>起動時もこの画面</span></label><p>次回のLauncherg起動時から、この画面を表示します。</p></div></details>
      <button class="exit-button" type="button" on:click={() => void exitMode()} disabled={exiting}><span class="i-material-symbols-desktop-windows-outline-rounded" aria-hidden="true" />{exiting ? "切り替え中…" : "通常画面へ"}</button>
    </div>
  </header>

  {#if message}
    <div class="notice" class:error={messageIsError} role={messageIsError ? "alert" : "status"}>{message}</div>
  {/if}
  {#if $collectionError}
    <div class="notice error" role="alert"><span>{$collectionError}</span><button type="button" on:click={retry} disabled={$loading}>再読み込み</button></div>
  {/if}

  {#if selected}
    <div class="game-detail">
      <img class="detail-backdrop" src={cover(selected)} alt="" aria-hidden="true" on:error={() => { if (selected) failedCover(selected.id); }} />
      <button type="button" class="back-button" on:click={returnToLibrary}><span class="i-material-symbols-arrow-back-rounded" aria-hidden="true" />ゲーム一覧へ</button>
      <div class="detail-body">
        <div class="detail-cover"><img src={cover(selected)} alt={selected.gamename} on:error={() => { if (selected) failedCover(selected.id); }} /></div>
        <div class="detail-info">
          <p class="eyebrow">{selected.brandname || "ライブラリ"}</p>
          <h1>{selected.gamename}</h1>
          <div class="game-stats"><span>プレイ時間 <strong>{formatPlayTime(selected.totalPlayTimeSeconds)}</strong></span>{#if selected.lastPlayAt}<span>最終プレイ <strong>{formatLastPlayed(selected.lastPlayAt)}</strong></span>{/if}</div>
          <button type="button" class="play-button" disabled={!canPlayInBigPicture(selected) || isLaunching} on:click={() => void play()}><span class={isLaunching ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-play-arrow-rounded"} aria-hidden="true" />{isLaunching ? "起動中…" : "プレイ"}</button>
          {#if !canPlayInBigPicture(selected)}<p class="detail-hint">起動先が未登録です。通常画面で実行ファイルを設定してください。</p>{:else}<p class="detail-hint">PCでゲームを起動し、プレイ時間を記録します。</p>{/if}
        </div>
      </div>
    </div>
  {:else}
    <div class="library-toolbar">
      <nav aria-label="ゲームの絞り込み">{#each filters as item}<button type="button" class:active={filter === item.value} aria-pressed={filter === item.value} on:click={() => { filter = item.value; savedListScroll = 0; if (listViewport) listViewport.scrollTop = 0; }}>{item.label}</button>{/each}</nav>
      <label class="search"><span class="i-material-symbols-search-rounded" aria-hidden="true" /><input type="search" aria-label="ゲームを検索" placeholder="タイトル・ブランドを検索" bind:value={search} /></label>
    </div>
    <div class="library-frame">
    <div class="library-viewport" bind:this={listViewport} use:restoreListScroll>
      {#if continueGame}
        <section class="continue-panel" aria-label="最近のゲームを続ける">
          <img src={cover(continueGame)} alt="" class="continue-art" on:error={() => { if (continueGame) failedCover(continueGame.id); }} />
          <div class="continue-content">
            <div class="continue-copy">
            <p class="continue-label">つづきから</p>
            <h1>{continueGame.gamename}</h1>
            <p class="continue-meta">{formatLastPlayed(continueGame.lastPlayAt ?? "")}にプレイ<span>累計 {formatPlayTime(continueGame.totalPlayTimeSeconds)}</span></p>
            </div>
            <div class="continue-actions"><button type="button" class="continue-play" disabled={$startingGameIds.has(continueGame.id)} on:click={() => void play(continueGame)}><span class={$startingGameIds.has(continueGame.id) ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-play-arrow-rounded"} aria-hidden="true" />{$startingGameIds.has(continueGame.id) ? "起動中…" : "プレイ"}</button><button type="button" class="continue-details" on:click={() => { if (continueGame) selectGame(continueGame.id); }}>ゲーム詳細</button></div>
          </div>
        </section>
      {/if}
      <div class="library-heading"><h2>{search.trim() ? "検索結果" : filterLabel}</h2><span>{games.length}作品</span></div>
      {#if $loading && $sidebarCollectionElements.length === 0}
        <div class="empty-state" role="status"><span class="i-material-symbols-progress-activity animate-spin" aria-hidden="true" /><h2>ゲームを読み込み中…</h2></div>
      {:else if games.length === 0}
        <div class="empty-state"><span class="i-material-symbols-videogame-asset-outline-rounded" aria-hidden="true" /><h2>{search ? "ゲームが見つかりません" : "表示できるゲームがありません"}</h2><p>{search ? "検索する言葉を変えてみてください。" : "「すべて」を選ぶか、通常画面でゲームを登録してください。"}</p>{#if search}<button type="button" on:click={() => search = ""}>検索をクリア</button>{:else if filter !== "all"}<button type="button" on:click={() => filter = "all"}>すべてのゲームを見る</button>{/if}</div>
      {:else}
        <div class="game-grid">{#each games as game (game.id)}<button type="button" class="game-tile" aria-label={`${game.gamename}のプレイ画面を開く`} on:click={() => selectGame(game.id)}><div class="tile-cover"><img src={cover(game)} alt="" loading="lazy" on:error={() => failedCover(game.id)} />{#if game.likeAt}<span class="liked-badge i-material-symbols-favorite-rounded" aria-label="お気に入り" />{/if}{#if !canPlayInBigPicture(game)}<span class="unavailable-badge">起動先未登録</span>{/if}</div><div class="tile-info"><h2>{game.gamename}</h2><span class="tile-meta">{game.lastPlayAt ? `${formatLastPlayed(game.lastPlayAt)}にプレイ` : "まだ遊んでいない作品"}</span></div></button>{/each}</div>
      {/if}
    </div>
    <nav class="scroll-controls" aria-label="作品一覧をスクロール"><button type="button" aria-label="前の作品へスクロール" on:click={() => scrollLibrary(-1)}><span class="i-material-symbols-keyboard-arrow-up-rounded" aria-hidden="true" /></button><button type="button" aria-label="次の作品へスクロール" on:click={() => scrollLibrary(1)}><span class="i-material-symbols-keyboard-arrow-down-rounded" aria-hidden="true" /></button></nav>
    </div>
    <footer class="mode-footer"><span><span class="i-material-symbols-touch-app-rounded" aria-hidden="true" />作品をタップして選択</span><span><kbd>Esc</kbd> 通常画面へ</span></footer>
  {/if}
</section>

<style>
  .big-picture {
    --touch-size: clamp(86px, 7vw, 270px);
    --space: clamp(24px, 2.5vw, 96px);
    --ink: #eff6fc;
    --muted: #a9bdcd;
    --accent: #66c0f4;
    height: 100%; display: flex; flex-direction: column; overflow: hidden;
    color: var(--ink); background: #101a24;
    font-family: "Yu Gothic UI", "Meiryo", system-ui, sans-serif;
    font-size: clamp(22px, 1.8vw, 70px);
  }
  .big-picture :global(button), .big-picture :global(input) { font: inherit; }
  .big-picture :global(button) { cursor: pointer; touch-action: manipulation; }
  .big-picture :global(button:disabled) { cursor: default; opacity: .5; }
  .big-picture :global(button:focus-visible), .big-picture :global(input:focus-visible), .big-picture :global(summary:focus-visible) { outline: 3px solid var(--accent); outline-offset: 4px; }
  .big-picture :global(button:active:not(:disabled)) { background-color: #32566d; }
  .mode-header { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 6px var(--space); background: #17232f; flex-shrink: 0; z-index: 3; }
  .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .brand img { width: clamp(36px, 3vw, 52px); height: auto; }
  .brand-name { font-size: 1.05em; font-weight: 700; letter-spacing: -.035em; }
  .mode-name { font-size: .66em; color: var(--muted); padding-left: 14px; border-left: 1px solid #436078; }
  .header-actions { display: flex; align-items: center; gap: 12px; }
  .mode-options { position: relative; }
  .mode-options summary { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: var(--touch-size); padding: 0 18px; cursor: pointer; list-style: none; color: var(--muted); font-size: .8em; border-radius: 8px; }
  .mode-options summary::-webkit-details-marker { display: none; }
  .mode-options summary:hover, .mode-options[open] summary { background: #263c4d; color: var(--ink); }
  .mode-options summary > span { width: 1.2em; height: 1.2em; }
  .options-panel { position: absolute; right: 0; top: calc(100% + 8px); width: 340px; max-width: calc(100vw - 48px); padding: 12px 20px 20px; border: 1px solid #3c5970; border-radius: 8px; background: #1b2b3a; box-shadow: 0 12px 32px #0008; }
  .options-panel p { margin: 4px 0 0; font-size: .7em; line-height: 1.6; color: var(--muted); }
  .startup-toggle { display: flex; align-items: center; gap: 14px; cursor: pointer; min-height: var(--touch-size); font-size: .86em; }
  .startup-toggle input { width: 30px; height: 30px; accent-color: var(--accent); cursor: pointer; }
  .exit-button, .back-button, .empty-state button, .notice button { min-height: var(--touch-size); padding: 0 22px; display: inline-flex; align-items: center; justify-content: center; gap: 12px; border: 1px solid #3a546b; border-radius: 8px; color: var(--ink); background: #223545; }
  .exit-button { font-size: .85em !important; }
  .exit-button:hover, .back-button:hover, .empty-state button:hover { background: #2b455a; }
  .exit-button span, .back-button span { width: 1.3em; height: 1.3em; }
  .library-toolbar { padding: 8px var(--space); display: flex; align-items: center; gap: 18px; justify-content: space-between; background: #101a24; flex-shrink: 0; }
  .library-toolbar nav { display: flex; gap: 4px; }
  .library-toolbar nav button { min-height: var(--touch-size); padding: 0 clamp(14px, 1.4vw, 28px); border: 0; border-bottom: 3px solid transparent; background: transparent; color: var(--muted); white-space: nowrap; font-size: .9em !important; }
  .library-toolbar nav button.active { color: var(--ink); border-bottom-color: var(--accent); background: #1d3348; }
  .library-toolbar nav button:hover { color: var(--ink); background: #203244; }
  .search { display: flex; align-items: center; gap: 10px; min-height: var(--touch-size); width: clamp(260px, 25vw, 460px); min-width: 0; background: #1a2b3a; border: 1px solid #344a5e; border-radius: 8px; padding: 0 18px; }
  .search span { width: 1.25em; height: 1.25em; color: var(--muted); flex-shrink: 0; }
  .search input { min-width: 0; width: 100%; border: 0; background: transparent; color: var(--ink); font-size: .8em !important; height: var(--touch-size); }
  .search input::placeholder { color: var(--muted); }
  .library-frame { position: relative; flex: 1; min-height: 0; }
  .library-viewport { height: 100%; overflow: auto; overscroll-behavior: contain; padding: 4px calc(var(--touch-size) + 24px) 24px var(--space); scrollbar-width: none; }
  .scroll-controls { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); display: flex; flex-direction: column; gap: 16px; }
  .scroll-controls button { display: flex; align-items: center; justify-content: center; width: var(--touch-size); height: var(--touch-size); padding: 0; border: 1px solid #3a546b; border-radius: 8px; color: var(--ink); background: #223545; }
  .scroll-controls button:hover { background: #35566d; }
  .scroll-controls span { width: 1.8em; height: 1.8em; }
  .continue-panel { position: relative; isolation: isolate; overflow: hidden; min-height: clamp(144px, 11.5vw, 460px); background: #1c3041; border-radius: 10px; }
  .continue-art { position: absolute; inset: 0 0 0 auto; height: 100%; width: 72%; object-fit: cover; object-position: center 35%; z-index: -2; }
  .continue-panel::before { content: ""; position: absolute; inset: 0; z-index: -1; background: linear-gradient(90deg, #192c3d 0%, #192c3df0 34%, #192c3d65 64%, #192c3d0d 100%); }
  .continue-content { padding: 24px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 24px; align-items: center; }
  .continue-label { color: var(--accent); margin: 0 0 4px; font-size: .7em; font-weight: 600; }
  .continue-content h1 { font-size: clamp(27px, 2.3vw, 88px); line-height: 1.25; font-weight: 700; letter-spacing: -.035em; margin: 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .continue-meta { display: flex; flex-wrap: wrap; gap: 20px; color: #c5d7e5; font-size: .66em; margin: 8px 0 0; }
  .continue-actions { display: flex; gap: 12px; }
  .continue-play, .continue-details { display: inline-flex; align-items: center; justify-content: center; gap: 12px; min-height: var(--touch-size); border: 0; border-radius: 6px; padding: 0 28px; }
  .continue-play { background: var(--accent); color: #10263a; min-width: 8em; font-weight: 700 !important; }
  .continue-play:hover:not(:disabled), .play-button:hover:not(:disabled) { background: #8bd4fc; }
  .continue-play span { width: 1.25em; height: 1.25em; }
  .continue-details { color: var(--ink); background: #263e51; font-size: .8em !important; }
  .continue-details:hover { background: #35566d; }
  .library-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 20px; padding: 12px 0 8px; }
  .library-heading h2 { font-size: .85em; font-weight: 600; margin: 0; }
  .library-heading > span { color: var(--muted); font-size: .7em; }
  .game-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: clamp(16px, 1.6vw, 30px); }
  .game-tile { padding: 0; text-align: left; border: 2px solid transparent; border-radius: 8px; background: #172735; color: inherit; min-width: 0; overflow: hidden; }
  .game-tile:hover, .game-tile:focus-visible { border-color: var(--accent); background: #223e53; }
  .tile-cover { aspect-ratio: 16 / 9; position: relative; background: #263b4f; overflow: hidden; }
  .tile-cover img { width: 100%; height: 100%; object-fit: cover; }
  .liked-badge { position: absolute; right: 12px; top: 12px; width: 26px; height: 26px; color: #ffb6cc; filter: drop-shadow(0 2px 4px #000c); }
  .unavailable-badge { position: absolute; bottom: 10px; left: 10px; padding: 5px 10px; border-radius: 4px; background: #101a24ec; font-size: .65em; }
  .tile-info { padding: 12px 14px 14px; }
  .tile-info h2 { font-size: .88em; line-height: 1.35; font-weight: 600; margin: 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.7em; }
  .tile-meta { display: none; }
  .mode-footer { display: flex; justify-content: space-between; padding: 10px var(--space); color: var(--muted); font-size: .65em; background: #17232f; flex-shrink: 0; }
  .mode-footer > span { display: flex; align-items: center; gap: 10px; }
  .mode-footer span > span { width: 1.2em; height: 1.2em; }
  .mode-footer kbd { font: inherit; border: 1px solid #526c80; border-radius: 3px; padding: 0 5px; }
  .notice { margin: 10px var(--space) 0; padding: 12px 18px; border-left: 4px solid var(--accent); background: #213a4d; display: flex; justify-content: space-between; align-items: center; gap: 16px; font-size: .8em; flex-shrink: 0; }
  .notice.error { color: #ffd8d8; border-color: #ff9a9a; background: #3c2932; }
  .notice button { white-space: nowrap; }
  .empty-state { min-height: 220px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 14px; padding: 30px; }
  .empty-state > span { width: 64px; height: 64px; color: var(--muted); }
  .empty-state h2 { margin: 0; font-size: 1.15em; }
  .empty-state p { color: var(--muted); margin: 0 0 12px; }
  .game-detail { position: relative; isolation: isolate; flex: 1; min-height: 0; overflow: auto; padding: 20px var(--space) var(--space); }
  .detail-backdrop { position: absolute; inset: 0 0 auto; width: 100%; height: 100%; object-fit: cover; opacity: .18; z-index: -2; }
  .game-detail::before { content: ""; position: absolute; inset: 0; z-index: -1; background: linear-gradient(0deg, #101a24 0%, #101a24cc 45%, #101a2422 100%); }
  .back-button { margin-bottom: 24px; background: #182c3de8; }
  .detail-body { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); gap: clamp(28px, 4vw, 80px); align-items: center; }
  .detail-cover { aspect-ratio: 16 / 10; border-radius: 10px; overflow: hidden; background: #263b4f; box-shadow: 0 16px 48px #0005; }
  .detail-cover img { width: 100%; height: 100%; object-fit: cover; }
  .eyebrow { margin: 0 0 10px; color: #bed7e8; font-size: .8em; }
  .detail-info h1 { margin: 0; font-size: clamp(30px, 2.7vw, 104px); line-height: 1.3; letter-spacing: -.035em; overflow-wrap: anywhere; font-weight: 700; }
  .game-stats { display: flex; flex-wrap: wrap; gap: 32px; margin: 24px 0; color: var(--muted); font-size: .76em; }
  .game-stats strong { display: block; margin-top: 5px; color: var(--ink); font-size: 1.1em; font-weight: 500; }
  .play-button { display: flex; align-items: center; justify-content: center; gap: 16px; width: 100%; min-height: clamp(102px, 8vw, 310px); background: var(--accent); color: #10263a; border: 0; border-radius: 8px; font-weight: 700 !important; font-size: 1.35em !important; }
  .play-button span { width: 1.25em; height: 1.25em; }
  .detail-hint { color: var(--muted); font-size: .7em; margin: 14px 0 0; line-height: 1.6; }
  @media (min-width: 1700px) { .continue-content { padding: 28px 36px; } .continue-meta { margin: 14px 0 18px; } .tile-info { padding: 20px; } }
  @media (max-width: 1050px) { .continue-content { grid-template-columns: 1fr; gap: 16px; } .mode-name { display: none; } .library-toolbar { flex-wrap: wrap; gap: 8px; } .search { width: 100%; } .library-toolbar nav { width: 100%; } .library-toolbar nav button { flex: 1; } .game-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  @media (max-width: 650px) { .mode-header { flex-wrap: wrap; } .brand { padding: 12px 0 4px; } .header-actions { width: 100%; justify-content: space-between; gap: 12px; } .exit-button { padding: 0 16px; } .library-toolbar nav { display: grid; grid-template-columns: 1fr 1fr; } .continue-content { grid-template-columns: 1fr; padding: 20px; gap: 16px; } .continue-panel::before { background: #192c3dce; } .continue-art { width: 100%; } .continue-actions { flex-wrap: wrap; } .continue-play { min-width: 180px; } .detail-body { grid-template-columns: 1fr; } .detail-cover { max-height: 260px; } .game-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .mode-footer span:last-child { display: none; } }
</style>
