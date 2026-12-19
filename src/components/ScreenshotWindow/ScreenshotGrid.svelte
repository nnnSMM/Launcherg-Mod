<script lang="ts">
    import { convertFileSrc } from "@tauri-apps/api/core";
    import type { CollectionElement, Screenshot } from "@/lib/types";
    import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
    import { createEventDispatcher } from "svelte";

    export let screenshots: Screenshot[] = [];
    export let gamesById: ReadonlyMap<number, CollectionElement> = new Map();
    export let list = false;
    export let filtered = false;
    export let selectionMode: boolean = false;
    export let selectedIds: Set<number> = new Set();
    export let scrollTop: number = 0;
    export let viewportHeight: number = 0;
    export let contentWidth: number = 0;

    const minTileWidth = 300;
    const gap = 16;
    const overscanRows = 3;
    const aspectRatio = 16 / 9;
    const dateFormat = new Intl.DateTimeFormat("ja-JP", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
    });

    const dispatch = createEventDispatcher();

    const handleClick = (screenshot: Screenshot) => {
        if (selectionMode) {
            dispatch("toggleSelection", screenshot.id);
        } else {
            dispatch("clickScreenshot", screenshot);
        }
    };

    type VisibleScreenshot = {
        screenshot: Screenshot;
        src: string;
        title: string;
        createdAtText: string;
        top: number;
        left: number;
        isSelected: boolean;
    };

    $: columnCount = list ? 1 : Math.max(
        1,
        Math.floor((Math.max(contentWidth, minTileWidth) + gap) / (minTileWidth + gap)),
    );
    $: tileWidth = ((contentWidth || minTileWidth) - gap * (columnCount - 1)) / columnCount;
    $: tileHeight = list ? 76 : Math.floor(tileWidth / aspectRatio) + 50;
    $: rowGap = list ? 0 : gap;
    $: rowHeight = tileHeight + rowGap;
    $: totalRows = Math.ceil(screenshots.length / columnCount);
    $: virtualHeight = totalRows > 0
        ? totalRows * rowHeight - rowGap
        : 0;
    $: maxScrollTop = Math.max(
        0,
        virtualHeight - Math.max(viewportHeight, 0),
    );
    $: clampedScrollTop = Math.min(Math.max(scrollTop, 0), maxScrollTop);
    $: startRow = viewportHeight > 0
        ? Math.max(0, Math.floor(clampedScrollTop / rowHeight) - overscanRows)
        : 0;
    $: endRow = viewportHeight > 0
        ? Math.min(
            totalRows - 1,
            Math.ceil((clampedScrollTop + viewportHeight) / rowHeight) +
                overscanRows,
        )
        : overscanRows - 1;
    $: startIndex = startRow * columnCount;
    $: endIndex = Math.min(
        screenshots.length,
        (endRow + 1) * columnCount,
    );

    // 表示形式を切り替える前後で先頭行の画像を同じ位置に保つ。
    export function anchorIndex(offset: number) {
        return Math.floor(Math.max(0, offset) / rowHeight) * columnCount;
    }

    export function offsetFor(index: number) {
        return Math.min(maxScrollTop, Math.floor(index / columnCount) * rowHeight);
    }

    $: visibleScreenshots = screenshots
        .slice(startIndex, endIndex)
        .map((screenshot, localIndex): VisibleScreenshot => {
            const index = startIndex + localIndex;
            const row = Math.floor(index / columnCount);
            const col = index % columnCount;
            const captured = new Date(screenshot.createdAt);
            return {
                screenshot,
                title: gamesById.get(screenshot.gameId)?.gamename || "作品名不明",
                src: convertFileSrc(
                    screenshot.thumbnailFilename ?? screenshot.filename,
                ),
                createdAtText: Number.isNaN(captured.getTime()) ? "撮影日時不明" : dateFormat.format(captured),
                top: row * rowHeight,
                left: col * (tileWidth + gap),
                isSelected: selectedIds.has(screenshot.id),
            };
        });
</script>

{#if screenshots.length === 0}
    <div
        class="flex items-center justify-center h-full text-text-secondary select-none"
    >
        <div class="text-center empty" role="status">
            <LibraryIcon name="image" size={28} />
            <h2>スクリーンショットがありません</h2>
            {#if filtered}
                <button on:click={() => dispatch("clearFilter")}>すべてのゲームを表示</button>
            {/if}
        </div>
    </div>
{:else}
    <div class="relative" style="height: {virtualHeight}px;">
        {#each visibleScreenshots as item (item.screenshot.id)}
            {@const screenshot = item.screenshot}
            <button
                class="screenshot-card"
                class:list
                class:marked={selectionMode && item.isSelected}
                style="left: {item.left}px; top: {item.top}px; width: {tileWidth}px; height: {tileHeight}px;"
                aria-pressed={selectionMode ? item.isSelected : undefined}
                aria-label={item.title + " " + item.createdAtText}
                title={item.title + "\n" + item.createdAtText}
                on:click={() => handleClick(screenshot)}
            >
                <span class="preview">
                    <img src={item.src} alt={screenshot.filename} loading="lazy" decoding="async" />
                    {#if selectionMode}
                        <span class="marker">
                            {#if item.isSelected}<LibraryIcon name="check" size={16} />{/if}
                        </span>
                    {/if}
                </span>
                <span class="caption">
                    <strong>{item.title}</strong>
                    <span>{item.createdAtText}</span>
                </span>
                {#if list && !selectionMode}<LibraryIcon name="next" />{/if}
            </button>
        {/each}
    </div>
{/if}

<style>
    .empty { padding: 24px; }
    .empty :global(svg) { margin: 0 auto 12px; color: var(--highlight); }
    .empty h2 { font-size: 15px; font-weight: 600; color: rgb(var(--color-text-primary)); }
    .empty button {
        margin-top: 16px;
        padding: 8px 14px;
        font-size: 13px;
        font-weight: 550;
        border-radius: 8px;
        background: rgb(var(--color-bg-tertiary));
        border: 1px solid var(--color-border-primary);
    }
    .empty button:hover { color: var(--highlight); }
    .screenshot-card {
        position: absolute;
        display: flex;
        flex-direction: column;
        padding: 0;
        text-align: left;
        border: 0;
        background: transparent;
        color: rgb(var(--color-text-secondary));
        transition: background-color 120ms ease;
    }
    .preview {
        position: relative;
        width: 100%;
        height: calc(100% - 50px);
        flex: none;
        background: rgb(var(--color-bg-secondary));
        border-radius: 8px;
        overflow: hidden;
    }
    .preview img { width: 100%; height: 100%; object-fit: cover; }
    .preview::after {
        content: "";
        position: absolute;
        inset: 0;
        border-radius: inherit;
        border: 1px solid var(--color-border-primary);
    }
    .marker {
        display: grid;
        place-items: center;
        width: 22px;
        height: 22px;
        position: absolute;
        top: 8px;
        left: 8px;
        background: #0008;
        color: white;
        border: 2px solid #fffd;
        border-radius: 50%;
    }
    .caption {
        display: flex;
        flex-direction: column;
        width: 100%;
        min-width: 0;
        gap: 2px;
        padding: 8px 2px 0;
    }
    .caption strong, .caption span {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .caption strong { font-size: 14px; line-height: 20px; font-weight: 600; color: rgb(var(--color-text-primary)); }
    .caption span { font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
    .list {
        flex-direction: row;
        align-items: center;
        padding: 8px 12px;
        gap: 16px;
        border-bottom: 1px solid var(--color-border-primary);
    }
    .list .preview { width: 96px; height: 54px; border-radius: 6px; }
    .list .caption { flex: 1; flex-direction: row; align-items: center; gap: 16px; padding: 0; }
    .list .caption span { flex: none; margin-left: auto; }
    .list:hover { background: rgb(var(--color-bg-secondary)); }
    .list.marked { background: var(--selection); }
    .screenshot-card:hover .caption strong, .marked .caption strong { color: var(--highlight); }
    .screenshot-card:hover .preview::after { border-color: var(--highlight); }
    .marked .preview::after { border: 3px solid var(--highlight); }
    :global(html[data-theme="light"]) .screenshot-card:not(.marked) .marker {
        background: rgba(var(--color-bg-secondary), .92);
        border-color: rgb(var(--color-text-tertiary));
    }
    .marked .marker { background: rgb(var(--color-accent-primary)); }
    @media (max-width: 610px) {
        .list { gap: 10px; padding-inline: 4px; }
        .list .caption { flex-direction: column; align-items: stretch; gap: 4px; }
        .list .caption span { margin-left: 0; font-size: 12px; }
        .list .preview { width: 78px; height: 44px; }
    }
</style>
