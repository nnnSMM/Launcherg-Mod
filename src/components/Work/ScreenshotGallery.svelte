<script lang="ts">
    import { onMount } from "svelte";
    import { screenshotPreview } from "@/lib/screenshotPreview";
    import { open } from "@tauri-apps/plugin-dialog";
    import { listen } from "@tauri-apps/api/event";
    import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
    import type { Screenshot } from "@/lib/types";
    import {
        commandGetGameScreenshots,
        commandImportScreenshot,
        commandOpenScreenshotWindow,
    } from "@/lib/command";
    import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
    import { showErrorToast } from "@/lib/toast";
    import { manageAsyncCleanup } from "@/lib/asyncCleanup";
    import { importScreenshotsBounded } from "@/lib/importScreenshots";

    export let gameId: number;

    const isDemoBuild = import.meta.env.BASE_URL === "./";

    let screenshots: Screenshot[] = [];
    let isLoading = false;
    let loadError = "";
    let isDestroyed = false;
    let loadRequestId = 0;
    let isLoadCycleActive = false;
    let activeImports = 0;
    let refreshAfterImport = false;
    let loadCycle: Promise<void> = Promise.resolve();
    let queuedLoadRequest:
        | { gameId: number; requestId: number }
        | undefined;
    let gridWidth = 0;
    let viewportHeight = 0;
    let currentPage = 1;
    const TILE_GAP = 6;
    const APP_CHROME_HEIGHT = 80;
    const GALLERY_HEADER_HEIGHT = 58;
    const GALLERY_FOOTER_HEIGHT = 58;
    const GRID_VERTICAL_PADDING = 32;
    const BOTTOM_BREATHING_ROOM = 44;
    const MIN_PREVIEW_ROWS = 2;
    const MAX_PREVIEW_COLUMNS = 8;
    const MIN_TILE_WIDTH = 240;
    const MAX_TILE_WIDTH = 340;

    const getTileHeight = (width: number, columns: number) => {
        if (!width || columns <= 0) return 1;
        const tileWidth = (width - TILE_GAP * (columns - 1)) / columns;
        return Math.max(1, tileWidth * 9 / 16);
    };

    const getFitRows = (height: number, tileHeight: number) =>
        Math.max(1, Math.floor((height + TILE_GAP) / (tileHeight + TILE_GAP)));

    const choosePreviewColumns = (width: number, height: number) => {
        if (!width || !height) return 2;

        const minColumns = Math.max(
            2,
            Math.ceil((width + TILE_GAP) / (MAX_TILE_WIDTH + TILE_GAP)),
        );
        const maxColumns = Math.max(
            minColumns,
            Math.min(
                MAX_PREVIEW_COLUMNS,
                Math.floor((width + TILE_GAP) / (MIN_TILE_WIDTH + TILE_GAP)),
            ),
        );

        for (let columns = minColumns; columns <= maxColumns; columns++) {
            const rows = getFitRows(height, getTileHeight(width, columns));
            if (rows < MIN_PREVIEW_ROWS) {
                continue;
            }
            return columns;
        }

        return maxColumns;
    };

    const performScreenshotsLoad = async (
        requestedGameId: number,
        requestId: number,
    ) => {
        try {
            const nextScreenshots =
                await commandGetGameScreenshots(requestedGameId);
            if (
                !isDestroyed
                && requestId === loadRequestId
                && requestedGameId === gameId
            ) {
                screenshots = nextScreenshots
                    .map(shot => ({ shot, time: Date.parse(shot.createdAt) }))
                    .sort((a, b) => b.time - a.time)
                    .map(({ shot }) => shot);
                loadError = "";
            }
        } catch (e) {
            if (
                !isDestroyed
                && requestId === loadRequestId
                && requestedGameId === gameId
            ) {
                loadError = getFriendlyErrorMessage(
                    e,
                    "スクリーンショットの読み込みに失敗しました",
                );
                reportError("screenshots.load", e);
            }
        }
    };

    const loadScreenshots = (requestedGameId = gameId): Promise<void> => {
        if (isDestroyed) {
            return Promise.resolve();
        }

        queuedLoadRequest = {
            gameId: requestedGameId,
            requestId: ++loadRequestId,
        };
        loadError = "";
        isLoading = true;
        if (isLoadCycleActive) {
            return loadCycle;
        }

        const runLoadCycle = async () => {
            try {
                while (!isDestroyed && queuedLoadRequest !== undefined) {
                    const nextRequest = queuedLoadRequest;
                    queuedLoadRequest = undefined;
                    await performScreenshotsLoad(
                        nextRequest.gameId,
                        nextRequest.requestId,
                    );
                }
            } finally {
                isLoadCycleActive = false;
                if (!isDestroyed) {
                    isLoading = false;
                }
            }
        };

        isLoadCycleActive = true;
        loadCycle = runLoadCycle();
        return loadCycle;
    };

    onMount(() => {
        isDestroyed = false;
        const disposeListener = manageAsyncCleanup(
            listen<number | Screenshot>("screenshots-updated", ({ payload }) => {
                const id = typeof payload === "number" ? payload : payload.gameId;
                if (isDestroyed || id !== gameId) return;
                if (activeImports) refreshAfterImport = true;
                else if (typeof payload === "number" || isLoadCycleActive || loadError) {
                    void loadScreenshots();
                } else if (!screenshots.some(shot => shot.id === payload.id)) {
                    screenshots = [payload, ...screenshots];
                }
            }),
            (error) => reportError("screenshots.listen", error),
        );
        void loadScreenshots();
        return () => {
            isDestroyed = true;
            loadRequestId += 1;
            queuedLoadRequest = undefined;
            disposeListener();
        };
    });

    const handleImport = async () => {
        if (isDemoBuild) return;
        try {
            const selected = await open({
                multiple: true,
                filters: [
                    {
                        name: "画像",
                        extensions: ["png", "jpg", "jpeg", "webp"],
                    },
                ],
            });

            if (!selected) return;

            let paths: string[] = [];
            if (Array.isArray(selected)) {
                paths = selected.map((s) =>
                    typeof s === "string" ? s : (s as any).path,
                );
            } else if (typeof selected === "string") {
                paths = [selected];
            } else if (selected && typeof selected === "object") {
                if ("path" in selected) {
                    paths = [(selected as any).path];
                }
            }

            const requestedGameId = gameId;
            activeImports++;
            try {
                await importScreenshotsBounded(paths, async (path) => {
                    await commandImportScreenshot(requestedGameId, path);
                    if (requestedGameId === gameId) refreshAfterImport = true;
                });
            } finally {
                activeImports--;
                if (!activeImports && refreshAfterImport && !isDestroyed) {
                    refreshAfterImport = false;
                    void loadScreenshots();
                }
            }
        } catch (e) {
            reportError("screenshots.import", e);
            showErrorToast(getFriendlyErrorMessage(e, "スクリーンショットのインポートに失敗しました"));
        }
    };

    const openViewer = async (screenshot?: Screenshot) => {
        await commandOpenScreenshotWindow(
            gameId,
            screenshot?.id,
            screenshot,
        );
    };

    const dateFormat = new Intl.DateTimeFormat("ja-JP", {
        year: "numeric", month: "2-digit", day: "2-digit",
    });
    const formatCreatedAt = (value: string) => {
        const time = Date.parse(value);
        return Number.isNaN(time) ? "撮影日時不明" : dateFormat.format(time);
    };

    $: availableGalleryHeight = Math.max(
        1,
        viewportHeight -
            APP_CHROME_HEIGHT -
            GALLERY_HEADER_HEIGHT -
            GRID_VERTICAL_PADDING -
            BOTTOM_BREATHING_ROOM,
    );
    $: previewColumns = choosePreviewColumns(gridWidth, availableGalleryHeight);
    $: tileHeight = getTileHeight(gridWidth, previewColumns);
    $: rowsWithoutFooter = Math.max(
        1,
        Math.floor((availableGalleryHeight + TILE_GAP) / (tileHeight + TILE_GAP)),
    );
    $: needsFooter = screenshots.length > previewColumns * rowsWithoutFooter;
    $: availableRowsHeight = needsFooter
        ? Math.max(tileHeight, availableGalleryHeight - GALLERY_FOOTER_HEIGHT)
        : availableGalleryHeight;
    $: previewRows = !gridWidth ? MIN_PREVIEW_ROWS : Math.max(
        1,
        Math.floor((availableRowsHeight + TILE_GAP) / (tileHeight + TILE_GAP)),
    );
    $: pageSize = previewColumns * previewRows;
    $: pageCount = Math.max(1, Math.ceil(screenshots.length / pageSize));
    $: if (currentPage > pageCount) currentPage = pageCount;
    $: if (currentPage < 1) currentPage = 1;
    $: pageStart = (currentPage - 1) * pageSize;
    $: pageEnd = Math.min(pageStart + pageSize, screenshots.length);
    $: previewScreenshots = screenshots.slice(pageStart, pageEnd);
    $: hasMultiplePages = pageCount > 1;

    const goToPrevPage = () => {
        currentPage = Math.max(1, currentPage - 1);
    };

    const goToNextPage = () => {
        currentPage = Math.min(pageCount, currentPage + 1);
    };
</script>

<svelte:window bind:innerHeight={viewportHeight} />

<header class="detail-heading">
    <h2>
        <LibraryIcon name="image" size={20} />スクリーンショット
        {#if screenshots.length}
            <span class="gallery-count">{screenshots.length}枚</span>
        {/if}
    </h2>
    <div class="gallery-controls" class:paged={hasMultiplePages}>
        {#if hasMultiplePages}
            <div class="page-controls" role="group" aria-label="ページ移動">
                <button type="button" on:click={goToPrevPage} disabled={currentPage === 1} aria-label="前のページ">
                    <LibraryIcon name="previous" />
                </button>
                <span>{currentPage} / {pageCount}</span>
                <button type="button" on:click={goToNextPage} disabled={currentPage === pageCount} aria-label="次のページ">
                    <LibraryIcon name="next" />
                </button>
            </div>
        {/if}
        <button type="button" class="import-shots" on:click={handleImport} aria-label="スクリーンショットをインポート" title="インポート">
            <LibraryIcon name="upload" size={16} />インポート
        </button>
        <button type="button" class="detail-action" on:click={() => openViewer()} aria-label="スクリーンショット一覧を開く">
            <LibraryIcon name="external" size={16} /><span>一覧<span class="action-suffix">を開く</span></span>
        </button>
    </div>
</header>

{#if loadError}
    <div class="gallery-error" class:only-error={!screenshots.length} role="alert">
        <span>{loadError}</span>
        <button type="button" on:click={() => void loadScreenshots()} disabled={isLoading}>
            {isLoading ? "読み込み中…" : "再読み込み"}
        </button>
    </div>
{/if}
{#if !screenshots.length}
    {#if !loadError}
        <div class="detail-empty" role="status">
            <LibraryIcon name="image" size={28} />
            {#if isLoading}
                <p>スクリーンショットを読み込み中…</p>
            {:else}
                <p>まだスクリーンショットはありません</p>
                {#if !isDemoBuild}
                    <span>保存済みの画像は「インポート」から追加できます。</span>
                {/if}
            {/if}
        </div>
    {/if}
{:else}
    <div class="gallery-panel">
        <!-- 旧パネルの左右の余白と枠線の幅を保ち、列数とページ当たりの枚数を維持する。 -->
        <div
            bind:clientWidth={gridWidth}
            class="grid gap-1.5 mx-[21px] p-3 lg:mx-[29px] lg:p-4"
            style="grid-template-columns: repeat({previewColumns}, minmax(0, 1fr));"
        >
            {#each previewScreenshots as screenshot (screenshot.id)}
                <div class="min-w-0">
                    <button
                        type="button"
                        class="group relative aspect-video w-full cursor-pointer overflow-hidden rounded border border-border-primary/60 bg-bg-secondary/20 shadow-sm transition-all hover:-translate-y-0.5 hover:border-accent-accent/70 hover:shadow-lg focus-visible:ring-2 focus-visible:ring-accent-accent"
                        on:click={() => openViewer(screenshot)}
                        aria-label={`${screenshot.filename}を開く`}
                    >
                        <img
                            use:screenshotPreview={screenshot}
                            alt={screenshot.filename}
                            class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            loading="lazy"
                            decoding="async"
                        />
                        <div
                            class="shot-shade absolute inset-0 bg-gradient-to-t from-black/65 via-black/0 to-black/0 opacity-75 transition-opacity group-hover:opacity-100"
                        />
                        <div
                            class="shot-caption absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-2"
                        >
                            <div
                                class="min-w-0 truncate text-left text-[11px] font-medium leading-tight text-white/90"
                            >
                                {formatCreatedAt(screenshot.createdAt)}
                            </div>
                            <div
                                class="i-material-symbols-open-in-new-rounded h-4 w-4 shrink-0 text-white/90 opacity-0 transition-opacity group-hover:opacity-100"
                            />
                        </div>
                    </button>
                </div>
            {/each}
        </div>
        {#if hasMultiplePages}
            <div class="gallery-range" aria-live="polite">
                {pageStart + 1}〜{pageEnd}枚目を表示中（全{screenshots.length}枚）
            </div>
        {/if}
    </div>
{/if}

<style>
    .gallery-controls, .page-controls, .gallery-error {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .gallery-count, .page-controls span, .gallery-range {
        color: rgb(var(--color-text-tertiary));
        font-size: 13px;
        font-weight: 500;
    }
    .gallery-controls { flex-wrap: wrap; justify-content: flex-end; margin-left: auto; }
    .gallery-controls button:not(.detail-action), .gallery-error button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 34px;
        padding: 0 12px;
        border-radius: 8px;
        border: 1px solid var(--detail-edge);
        background: var(--detail-surface);
        color: rgb(var(--color-text-secondary));
        font-size: 13px;
        font-weight: 550;
    }
    .gallery-controls .page-controls button { padding: 0; width: 34px; }
    .page-controls { gap: 4px; margin-right: 4px; }
    .page-controls span { min-width: 46px; text-align: center; }
    .gallery-controls button:not(.detail-action):enabled:hover, .gallery-error button:enabled:hover {
        color: var(--highlight);
        background: rgb(var(--color-bg-tertiary));
    }
    button:disabled { opacity: .45; cursor: not-allowed; }
    .gallery-controls button:focus-visible, .gallery-error button:focus-visible { outline: 2px solid var(--highlight); outline-offset: 2px; }
    .gallery-panel {
        border: 1px solid var(--detail-edge);
        border-radius: 10px;
        background: var(--detail-surface);
    }
    .gallery-range {
        border-top: 1px solid var(--detail-edge);
        text-align: center;
        padding: 12px;
    }
    .gallery-error {
        justify-content: space-between;
        padding: 12px 16px;
        margin-bottom: 12px;
        font-size: 13px;
        color: rgb(var(--color-accent-error));
        background: rgba(var(--color-accent-error), .08);
        border: 1px solid rgba(var(--color-accent-error), .3);
        border-radius: 10px;
        overflow-wrap: anywhere;
    }
    .gallery-error button { flex: none; }
    .only-error { min-height: 184px; flex-direction: column; justify-content: center; gap: 14px; text-align: center; }
    @media (max-width: 560px) {
        .gallery-controls.paged { width: 100%; }
        .page-controls { margin-right: auto; }
    }
    @media (max-width: 400px) {
        .paged .import-shots :global(svg), .paged .action-suffix { display: none; }
        .gallery-controls.paged .import-shots { padding-inline: 8px; }
    }
    :global(html[data-theme="light"]) .shot-shade {
        background: linear-gradient(transparent, rgba(var(--color-bg-secondary), .95) 60%, rgb(var(--color-bg-secondary)));
        top: auto;
        height: 54px;
        opacity: 1;
    }
    :global(html[data-theme="light"]) .shot-caption > div { color: rgb(var(--color-text-primary)); }
</style>
