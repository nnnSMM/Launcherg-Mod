<script lang="ts">
    import { onMount } from "svelte";
    import { convertFileSrc } from "@tauri-apps/api/core";
    import { open } from "@tauri-apps/plugin-dialog";
    import { listen } from "@tauri-apps/api/event";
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
    let loadCycle: Promise<void> = Promise.resolve();
    let queuedLoadRequest:
        | { gameId: number; requestId: number }
        | undefined;
    let gridWidth = 0;
    let viewportHeight = 0;
    let currentPage = 1;
    const TILE_GAP = 12;
    const APP_CHROME_HEIGHT = 80;
    const GALLERY_HEADER_HEIGHT = 58;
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
        if (width < 420) return 1;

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
                screenshots = nextScreenshots;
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
        const setup = async () => {
            await loadScreenshots();
            if (isDestroyed) {
                return () => {};
            }
            return listen<number>("collection-element-updated", (event) => {
                if (event.payload === gameId) {
                    void loadScreenshots();
                }
            });
        };

        const disposeListener = manageAsyncCleanup(
            setup(),
            (error) => reportError("screenshots.listen", error),
        );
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
            await importScreenshotsBounded(
                paths,
                (path) => commandImportScreenshot(requestedGameId, path),
            );

            if (!isDestroyed && requestedGameId === gameId) {
                await loadScreenshots();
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

    const timestamp = new Intl.DateTimeFormat("ja-JP", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    const formatCreatedAt = (value: string) => {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? "日時不明" : timestamp.format(date);
    };

    $: sortedScreenshots = [...screenshots].sort(
        (a, b) =>
            new Date(b.createdAt).getTime() -
            new Date(a.createdAt).getTime(),
    );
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
    $: previewRows = getFitRows(availableGalleryHeight, tileHeight);
    $: pageSize = previewColumns * previewRows;
    $: pageCount = Math.max(1, Math.ceil(screenshots.length / pageSize));
    $: if (currentPage > pageCount) currentPage = pageCount;
    $: if (currentPage < 1) currentPage = 1;
    $: pageStart = (currentPage - 1) * pageSize;
    $: pageEnd = Math.min(pageStart + pageSize, screenshots.length);
    $: previewScreenshots = sortedScreenshots.slice(pageStart, pageEnd);
    $: hasMultiplePages = pageCount > 1;
    $: visibleRangeText = hasMultiplePages
        ? `${pageStart + 1}–${pageEnd} / ${screenshots.length}枚`
        : `${screenshots.length}枚`;

    const goToPrevPage = () => {
        currentPage = Math.max(1, currentPage - 1);
    };

    const goToNextPage = () => {
        currentPage = Math.min(pageCount, currentPage + 1);
    };
</script>

<svelte:window bind:innerHeight={viewportHeight} />

<div class="shot-gallery">
    <div
        class="shot-tools"
    >
        <div class="flex min-w-0 items-center gap-2">
            <div class="i-material-symbols-image-outline h-5 w-5 shrink-0 color-ui-tertiary" />
            <h2 class="truncate text-h3 font-bold text-text-primary">
                スクリーンショット
            </h2>
            <span
                class="shot-count" aria-live="polite"
            >
                {visibleRangeText}
            </span>
        </div>
        <div class="shot-actions">
            {#if hasMultiplePages}
                <div class="mr-1 flex items-center gap-1">
                    <button
                        type="button"
                        on:click={goToPrevPage}
                        disabled={currentPage === 1}
                        aria-label="前のページ"
                        class="inline-flex h-8 w-8 items-center justify-center rounded border border-border-primary bg-bg-button/20 text-text-primary transition-colors hover:bg-bg-button-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        <div class="i-material-symbols-chevron-left-rounded h-5 w-5" />
                    </button>
                    <button
                        type="button"
                        on:click={goToNextPage}
                        disabled={currentPage === pageCount}
                        aria-label="次のページ"
                        class="inline-flex h-8 w-8 items-center justify-center rounded border border-border-primary bg-bg-button/20 text-text-primary transition-colors hover:bg-bg-button-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        <div class="i-material-symbols-chevron-right-rounded h-5 w-5" />
                    </button>
                </div>
            {/if}
            <button
                type="button"
                on:click={handleImport}
                aria-label="スクリーンショットをインポート"
                class="inline-flex h-8 items-center gap-1.5 rounded border border-border-primary bg-bg-button/25 px-2.5 text-body3 font-medium text-text-primary transition-colors hover:bg-bg-button-hover focus-visible:ring-2 focus-visible:ring-accent-accent"
                disabled={isDemoBuild}
                title={isDemoBuild ? "アプリで利用できます" : "画像ファイルから追加"}
            >
                <div class="i-material-symbols-upload h-4 w-4" />
                インポート
            </button>
            <button
                type="button"
                on:click={() => openViewer()}
                aria-label="スクリーンショット一覧を開く"
                class="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded bg-accent-accent px-2.5 text-body3 font-medium text-white transition-colors hover:bg-accent-accent/80 focus-visible:ring-2 focus-visible:ring-accent-accent"
            >
                <div class="i-material-symbols-open-in-new h-4 w-4" />
                一覧を開く
            </button>
        </div>
    </div>

    {#if loadError && screenshots.length === 0}
        <div
            class="m-4 flex flex-col items-center rounded-lg border border-accent-error/50 bg-accent-error/10 px-4 py-10 text-center lg:m-5"
            role="alert"
        >
            <div class="i-material-symbols-error-outline-rounded mb-3 h-8 w-8 text-accent-error" />
            <p class="text-body3 text-accent-error">{loadError}</p>
            <button
                type="button"
                class="mt-4 rounded border border-accent-error/50 px-3 py-1.5 text-body3 text-accent-error hover:bg-accent-error/10 disabled:cursor-not-allowed disabled:opacity-50"
                on:click={() => void loadScreenshots()}
                disabled={isLoading}
            >
                {isLoading ? "読み込み中…" : "再読み込み"}
            </button>
        </div>
    {:else if isLoading && screenshots.length === 0}
        <div
            class="m-4 flex items-center justify-center rounded-lg border border-dashed border-border-primary bg-bg-secondary/20 px-4 py-12 text-body3 text-text-secondary lg:m-5"
            role="status"
        >
            スクリーンショットを読み込み中…
        </div>
    {:else}
        {#if loadError}
            <div
                class="mx-4 mt-4 flex items-center justify-between gap-3 rounded-lg border border-accent-error/50 bg-accent-error/10 px-4 py-3 text-body3 text-accent-error lg:mx-5"
                role="alert"
            >
                <span>{loadError}</span>
                <button
                    type="button"
                    class="shrink-0 rounded border border-accent-error/50 px-3 py-1 hover:bg-accent-error/10 disabled:opacity-50"
                    on:click={() => void loadScreenshots()}
                    disabled={isLoading}
                >
                    再読み込み
                </button>
            </div>
        {/if}
        {#if screenshots.length === 0}
        <div
            class="m-4 rounded-lg border border-dashed border-border-primary bg-bg-secondary/20 px-4 py-12 text-center text-body3 text-text-secondary lg:m-5"
        >
            スクリーンショットはまだありません。
            {#if !isDemoBuild}<p class="mt-2">インポートから保存済みの画像を追加できます。</p>{/if}
        </div>
        {:else}
        <div
            bind:clientWidth={gridWidth}
            class="grid" style:gap={TILE_GAP + "px"}
            style="grid-template-columns: repeat({previewColumns}, minmax(0, 1fr));"
        >
            {#each previewScreenshots as screenshot (screenshot.id)}
                <div class="min-w-0">
                    <button
                        type="button"
                        class="shot-tile"
                        on:click={() => openViewer(screenshot)}
                        aria-label={`${screenshot.filename}を開く`}
                    >
                        <img
                            src={convertFileSrc(
                                screenshot.thumbnailFilename ??
                                    screenshot.filename,
                            )}
                            alt={screenshot.filename}
                            loading="lazy"
                            decoding="async"
                        />
                        <span class="shot-caption">
                            {formatCreatedAt(screenshot.createdAt)}
                            <span class="i-material-symbols-open-in-new-rounded" aria-hidden="true" />
                        </span>
                    </button>
                </div>
            {/each}
        </div>
        {/if}
    {/if}
</div>

<style>
    .shot-gallery { font-variant-numeric: tabular-nums; }
    .shot-tools, .shot-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .shot-tools { justify-content: space-between; gap: 14px; margin-bottom: 18px; }
    .shot-tools h2 { font-size: 18px; font-weight: 650; }
    .shot-count { color: rgb(var(--color-text-tertiary)); font-size: 13px; white-space: nowrap; }
    .shot-actions button { border-radius: 7px; height: 36px; min-width: 36px; font-size: 13px; }
    .shot-actions button:disabled { opacity: .45; cursor: default; }
    .shot-actions button:not(:last-child):enabled:hover { background: rgb(var(--color-bg-tertiary)); }
    .shot-gallery button:focus-visible { outline: 2px solid rgb(var(--color-text-link)); outline-offset: 2px; }
    .shot-tile {
        position: relative;
        display: block;
        width: 100%;
        aspect-ratio: 16/9;
        border-radius: 8px;
        overflow: hidden;
        background: rgb(var(--color-bg-secondary));
    }
    .shot-tile img { width: 100%; height: 100%; object-fit: contain; }
    .shot-caption {
        display: flex;
        position: absolute;
        inset: auto 0 0;
        justify-content: space-between;
        align-items: center;
        padding: 32px 12px 10px;
        background: linear-gradient(transparent, #050914bf 82%);
        font-size: 12px;
        font-weight: 600;
        color: white;
    }
    .shot-caption span { font-size: 16px; }
    @media (hover: hover) {
        .shot-tile:not(:hover, :focus-visible) .shot-caption { opacity: 0; }
    }
    @media (max-width: 900px) {
        .shot-actions { width: 100%; }
        .shot-actions > div { margin-right: auto; }
    }
</style>
