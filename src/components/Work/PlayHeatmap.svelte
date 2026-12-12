<script lang="ts">
    import { convertFileSrc } from "@tauri-apps/api/core";
    import { commandGetCollectionElementDailyPlayTimes } from "@/lib/command";
    import type {
        CollectionElement,
        CollectionElementDailyPlayTime,
    } from "@/lib/types";
    import {
        buildPlayHeatmapForYear,
        calculateDominantColorFromImageData,
        fallbackHeatmapColor,
        heatmapColorForLevel,
        getPlayHeatmapYears,
        parseLocalDateKey,
        type PlayHeatmapDay,
        type RgbColor,
    } from "@/lib/playHeatmap";
    import { formatPlayTime } from "@/lib/utils";
    import { onDestroy, tick } from "svelte";
    import { withRequestTimeout } from "@/lib/requestTimeout";
    import { loadImageWithTimeout } from "@/lib/imageLoading";
    import { theme } from "@/store/theme";
    import { channels, getWorkPalette } from "./workPalette";

    export let element: CollectionElement | null = null;
    export let isTotalHeatmap = false;
    export let journal = false;
    export let totalPlayTimes: CollectionElementDailyPlayTime[] = [];
    export let dailyDataUnavailable = false;
    export let baseColor: RgbColor = fallbackHeatmapColor;

    let dailyPlayTimes: CollectionElementDailyPlayTime[] = [];
    let isLoading = true;
    let hasLoadError = false;
    let loadedElementId: number | null = null;
    let loadedPlayTimeVersion = "";
    let playTimeRequestId = 0;
    const palette = getWorkPalette();
    let loadedThumbnailSrc = "";
    let colorRequestId = 0;
    export let selectedYear = new Date().getFullYear();
    export let selectedDate = "";
    export let onPickDate: ((date: string) => void) | undefined = undefined;

    $: if (isTotalHeatmap) {
        isLoading = false;
        hasLoadError = false;
        loadedPlayTimeVersion = "";
    }

    $: thumbnailSrc =
        !palette && !journal && !isTotalHeatmap && element?.thumbnail && element.thumbnail.trim() !== ""
            ? convertFileSrc(element.thumbnail)
            : "";

    $: playTimeVersion =
        !isTotalHeatmap && element?.id
            ? `${element.id}:${element.totalPlayTimeSeconds}:${element.updatedAt}`
            : "";

    $: if (!isTotalHeatmap && element?.id && element.id !== loadedElementId) {
        loadedElementId = element.id;
        dailyPlayTimes = [];
        colorRequestId += 1;
        selectedYear = new Date().getFullYear();
        baseColor = fallbackHeatmapColor;
        loadedThumbnailSrc = "";
    }

    $: if (playTimeVersion && playTimeVersion !== loadedPlayTimeVersion && element?.id) {
        loadedPlayTimeVersion = playTimeVersion;
        void loadDailyPlayTimes(element.id);
    }

    $: if (thumbnailSrc !== loadedThumbnailSrc) {
        loadedThumbnailSrc = thumbnailSrc;
        if (thumbnailSrc) void loadThumbnailColor(thumbnailSrc);
        else {
            colorRequestId += 1;
            if (!isTotalHeatmap) baseColor = fallbackHeatmapColor;
        }
    }

    $: heatmapSource = isTotalHeatmap ? totalPlayTimes : dailyPlayTimes;
    $: availableYears = getPlayHeatmapYears(heatmapSource);
    $: heatmap = buildPlayHeatmapForYear(heatmapSource, selectedYear);
    $: isDailyDataUnavailable = hasLoadError || dailyDataUnavailable;
    $: displayColor = journal
        ? $theme === "light" ? { r: 36, g: 87, b: 124 } : { r: 156, g: 205, b: 232 }
        : (!isTotalHeatmap ? $palette?.[$theme] : null) ?? ($theme === "light" ? { r: 34, g: 85, b: 190 } : baseColor);
    $: baseColorText = channels(displayColor);
    $: latestActiveDay =
        [...heatmap.days].reverse().find((day) => day.seconds > 0) ?? null;
    $: latestActiveDayText = latestActiveDay
        ? formatHeatmapDate(latestActiveDay.date)
        : "なし";

    const loadDailyPlayTimes = async (collectionElementId: number) => {
        const requestId = ++playTimeRequestId;
        isLoading = true;
        hasLoadError = false;
        try {
            const rows =
                await commandGetCollectionElementDailyPlayTimes(collectionElementId);
            if (requestId !== playTimeRequestId) return;
            dailyPlayTimes = rows;
        } catch (e) {
            if (requestId !== playTimeRequestId) return;
            console.error("Failed to load daily play times", e);
            dailyPlayTimes = [];
            hasLoadError = true;
        } finally {
            if (requestId === playTimeRequestId) {
                isLoading = false;
            }
        }
    };

    const loadThumbnailColor = async (src: string) => {
        const requestId = ++colorRequestId;
        let objectUrl = "";
        try {
            // asset:// URL を img.src に直接渡すと canvas が CORS taint され
            // getImageData が SecurityError になるため、fetch → Blob → ObjectURL 経由にする
            const blob = await withRequestTimeout(async (signal) => {
                const response = await fetch(src, { signal });
                return response.blob();
            });
            objectUrl = URL.createObjectURL(blob);

            const image = await loadImageWithTimeout(objectUrl);
            if (requestId !== colorRequestId) return;

            const canvas = document.createElement("canvas");
            const size = 32; // 色の抽出だけに使うため、低解像度で処理する
            canvas.width = size;
            canvas.height = size;
            const context = canvas.getContext("2d", {
                willReadFrequently: true,
            });
            if (!context) return;

            context.filter = "blur(8px)";
            context.drawImage(image, 0, 0, size, size);
            const imageData = context.getImageData(0, 0, size, size);
            const color = calculateDominantColorFromImageData(imageData.data);
            if (requestId === colorRequestId && color) {
                baseColor = color;
            }
        } catch (e) {
            console.error("Failed to extract thumbnail color", e);
            if (requestId === colorRequestId) {
                baseColor = fallbackHeatmapColor;
            }
        } finally {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        }
    };

    const dayFormatter = new Intl.DateTimeFormat("ja-JP", {
        month: "long", day: "numeric", weekday: "short",
    });
    const formatHeatmapDate = (dateKey: string) => {
        const date = parseLocalDateKey(dateKey);
        return date ? dayFormatter.format(date) : dateKey;
    };

    const getHeatmapDayLabel = (day: PlayHeatmapDay) => {
        if (day.isOutsideRange) {
            return `${formatHeatmapDate(day.date)}: 選択期間外`;
        }
        if (day.isFuture) {
            return `${formatHeatmapDate(day.date)}: 未到来`;
        }
        if (day.seconds <= 0) {
            return `${formatHeatmapDate(day.date)}: 記録なし`;
        }
        return `${formatHeatmapDate(day.date)}: ${formatPlayTime(day.seconds)}`;
    };

    // Cells are stored in date order, with one week per column.
    let focusedLabel = "";
    $: entryDay = heatmap.days.find(day => day.date === selectedDate) ?? latestActiveDay ?? heatmap.days.find(day => day.isToday)
        ?? heatmap.days.find(day => !day.isOutsideRange);

    function focusDay(event: FocusEvent) {
        if (!(event.target instanceof HTMLElement)) return;
        const day = heatmap.days[Number(event.target.dataset.dayIndex)];
        if (!day || day.isOutsideRange) return;
        entryDay = day;
        focusedLabel = event.target.getAttribute("aria-label") ?? "";
    }

    let scroller: HTMLDivElement;
    let calendarWidth = 0;
    let viewportWidth = 0;
    let scrollLeft = 0;
    const scrollWeeks = (direction: number) => {
        scroller.scrollBy({ left: direction * Math.max(1, viewportWidth - 48) });
    };

    async function revealSelection(node: HTMLDivElement, width: number, key: string) {
        if (!node || !width || !key) return;
        await tick();
        const active = node.querySelector<HTMLElement>('[aria-selected="true"]');
        if (!active) return;
        const rect = active.getBoundingClientRect();
        const viewport = node.getBoundingClientRect();
        if (rect.left < viewport.left + 4 || rect.right > viewport.right - 4) {
            node.scrollLeft += rect.left - viewport.left - width / 2;
        }
    }
    $: if (onPickDate) void revealSelection(scroller, viewportWidth, selectedDate);

    function pickDay(event: MouseEvent | KeyboardEvent) {
        if (!onPickDate || !(event.target instanceof HTMLElement)) return;
        const day = heatmap.days[Number(event.target.dataset.dayIndex)];
        if (day?.seconds > 0 && !isDailyDataUnavailable) onPickDate(day.date);
    }

    function moveDay(event: KeyboardEvent) {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const cell = event.target as HTMLElement;
        if (cell.getAttribute("role") !== "gridcell") return;
        if (onPickDate && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            event.stopPropagation();
            pickDay(event);
            return;
        }
        const index = Number(cell.dataset.dayIndex);
        const offset = event.key === "ArrowLeft" ? -7 : event.key === "ArrowRight" ? 7
            : event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        const target = event.key === "Home" ? heatmap.days.findIndex(day => !day.isOutsideRange)
            : event.key === "End" ? heatmap.days.findLastIndex(day => !day.isOutsideRange)
            : offset ? index + offset : null;
        if (target === null) return;
        event.preventDefault();
        event.stopPropagation();
        const day = heatmap.days[target];
        if (!day || day.isOutsideRange) return;
        const grid = event.currentTarget as HTMLElement;
        const next = grid.children[target] as HTMLElement;
        next.focus({ preventScroll: true });
        next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }

    const legendLevels = [0, 1, 2, 3, 4, 5];

    onDestroy(() => {
        playTimeRequestId += 1;
        colorRequestId += 1;
    });
</script>

<section
    class:journal-heatmap={journal}
    class:history-heatmap={!!onPickDate}
    class="play-heatmap mt-8 border-t border-black/10 dark:border-white/10 pt-8"
    aria-labelledby="work-play-heatmap-title"
    style="--heatmap-rgb: {baseColorText};"
>
    <!-- ヘッダー行 -->
    <div class="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div class="flex items-center gap-2.5">
            <div class="heatmap-title-icon">
                {#if isTotalHeatmap}
                    <div class="i-material-symbols-grid-view-rounded h-4 w-4" />
                {:else}
                    <div class="i-material-symbols-calendar-month-outline-rounded h-4 w-4" />
                {/if}
            </div>
            <div>
                <h3
                    id="work-play-heatmap-title"
                    class="text-h3 text-text-primary font-bold drop-shadow-sm"
                >
                    {onPickDate ? "プレイカレンダー" : isTotalHeatmap ? "全体のアクティビティ" : "プレイヒートマップ"}
                </h3>
                <div class="mt-1 flex flex-wrap items-center gap-2">
                    {#if !onPickDate}
                    <span class="text-caption text-text-tertiary">
                        {isTotalHeatmap ? "すべてのゲーム" : "このゲーム"}の日別記録
                    </span>
                    {/if}
                    <select
                        aria-label="表示期間"
                        class="rounded-md border border-black/10 bg-bg-secondary px-2 py-1 text-caption font-semibold text-text-secondary outline-none transition-colors hover:bg-bg-tertiary focus:border-accent-primary dark:border-white/10"
                        bind:value={selectedYear}
                    >
                        {#each availableYears as year (year)}
                            <option value={year}>{year}年</option>
                        {/each}
                    </select>
                    {#if isTotalHeatmap && viewportWidth && calendarWidth > viewportWidth + 1}
                        <div class="calendar-controls">
                            <button type="button" aria-label="前の期間" disabled={scrollLeft < 1} on:click={() => scrollWeeks(-1)}>
                                <span class="i-material-symbols-chevron-left-rounded" />
                            </button>
                            <button type="button" aria-label="次の期間" disabled={scrollLeft + viewportWidth >= calendarWidth - 1} on:click={() => scrollWeeks(1)}>
                                <span class="i-material-symbols-chevron-right-rounded" />
                            </button>
                        </div>
                    {/if}
                </div>
            </div>
        </div>

        <!-- 統計カード -->
        <div class="flex flex-wrap items-center gap-2">
            <div class="stat-card">
                <div class="stat-card-icon i-material-symbols-calendar-today-rounded" />
                <div>
                    <div class="stat-card-label">記録日</div>
                    <div class="stat-card-value">{heatmap.activeDays}日</div>
                </div>
            </div>
            <div class="stat-card">
                <div class="stat-card-icon i-material-symbols-history-rounded" />
                <div>
                    <div class="stat-card-label">最新記録</div>
                    <div class="stat-card-value">{latestActiveDayText}</div>
                </div>
            </div>
            <div class="stat-card">
                <div class="stat-card-icon i-material-symbols-whatshot-rounded" />
                <div>
                    <div class="stat-card-label">{onPickDate ? "年合計" : "最長連続"}</div>
                    <div class="stat-card-value">{onPickDate ? formatPlayTime(heatmap.totalSeconds) : heatmap.longestStreakDays + "日"}</div>
                </div>
            </div>
        </div>
    </div>

    <!-- ヒートマップ本体 -->
    <div class="heatmap-container">
        <!-- グリッドエリア（min-height でローディング前後の高さ変化を抑止） -->
        <div class="overflow-x-auto custom-scrollbar pb-2 heatmap-scroll-area"
            bind:this={scroller} bind:clientWidth={viewportWidth} on:scroll={() => scrollLeft = scroller.scrollLeft}>
            <div class="heatmap-shell" bind:clientWidth={calendarWidth} style="--heatmap-weeks: {heatmap.weekCount};">
                <div
                    class="heatmap-months"
                    style="grid-template-columns: repeat({heatmap.weekCount}, var(--heatmap-cell));"
                >
                    {#each heatmap.months as month (month.weekIndex)}
                        <div
                            class="month-label"
                            style="grid-column: {month.weekIndex + 1} / span 4;"
                        >
                            {month.label}
                        </div>
                    {/each}
                </div>
                <div class="heatmap-body">
                    <div class="weekday-labels" aria-hidden="true">
                        <span>日</span>
                        <span>月</span>
                        <span>火</span>
                        <span>水</span>
                        <span>木</span>
                        <span>金</span>
                        <span>土</span>
                    </div>
                    <div
                        class="heatmap-grid"
                        style="grid-template-columns: repeat({heatmap.weekCount}, var(--heatmap-cell));"
                        role="grid"
                        tabindex="-1"
                        aria-label="日別プレイ記録"
                        on:click={pickDay}
                        on:keydown={moveDay}
                        on:focusin={focusDay}
                        on:focusout={() => focusedLabel = ""}
                    >
                        {#each heatmap.days as day, index (day.date)}
                            {@const label = getHeatmapDayLabel(day)}
                            <div
                                class="heatmap-cell"
                                class:today={day.isToday}
                                class:future={day.isFuture}
                                class:outside={day.isOutsideRange}
                                class:active={day.seconds > 0 && !day.isFuture}
                                data-heatmap-level={day.level}
                                role="gridcell"
                                tabindex={day.isOutsideRange ? undefined : entryDay === day ? 0 : -1}
                                aria-selected={onPickDate && day.seconds > 0 ? selectedDate === day.date : undefined}
                                data-day-index={index}
                                title={label}
                                aria-label={label}
                                style="grid-column: {day.weekIndex + 1}; grid-row: {day.weekday + 1}; background-color: {heatmapColorForLevel(displayColor, day.level)};"
                            />
                        {/each}
                    </div>
                </div>
            </div>
        </div>

        <!-- フッター行 -->
        <div class="heatmap-footer mt-4 flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-1.5 text-caption text-text-tertiary">
                {#if isLoading}
                    <div class="i-material-symbols-progress-activity w-3.5 h-3.5 animate-spin opacity-60" />
                    <span>読み込み中…</span>
                {:else if isDailyDataUnavailable}
                    <div class="i-material-symbols-error-outline-rounded w-3.5 h-3.5 opacity-60" />
                    <span>読み込み失敗</span>
                {:else if !isTotalHeatmap}
                    <div class="i-material-symbols-check-circle-outline-rounded w-3.5 h-3.5 opacity-60" />
                    <span>{heatmap.activeDays > 0 ? `${heatmap.activeDays}日の記録` : "記録なし"}</span>
                {:else if focusedLabel}
                    <span>{focusedLabel}</span>
                {:else if onPickDate && heatmap.activeDays > 0}
                    <span>色の付いた日を選ぶと、下の履歴にその日の作品を表示します</span>
                {:else if heatmap.activeDays > 0}
                    <span>合計 {formatPlayTime(heatmap.totalSeconds)}</span>
                    <span aria-hidden="true">·</span>
                    <span>記録日平均 {formatPlayTime(heatmap.totalSeconds / heatmap.activeDays)}</span>
                {:else}
                    <span>{selectedYear}年の記録はありません</span>
                {/if}
            </div>

            <!-- 凡例 -->
            <div class="legend-row">
                <span class="legend-text">少</span>
                <div class="legend-cells" aria-hidden="true">
                    {#each legendLevels as level}
                        <span
                            class="legend-cell"
                            class:legend-zero={level === 0}
                            data-heatmap-level={level}
                            style="background-color: {heatmapColorForLevel(displayColor, level)};"
                        />
                    {/each}
                </div>
                <span class="legend-text">多</span>
            </div>
        </div>
    </div>
</section>

<style>
    .calendar-controls { display: flex; gap: 4px; }
    .calendar-controls button {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border-radius: 6px;
        border: 1px solid var(--color-border-primary);
        background: rgb(var(--color-bg-secondary));
        font-size: 19px;
    }
    .calendar-controls button:disabled { opacity: .4; }
    .calendar-controls button:enabled:hover { background: rgb(var(--color-bg-tertiary)); }
    .calendar-controls button:focus-visible { outline: 2px solid rgb(var(--color-text-link)); }
    .play-heatmap {
        min-width: 0;
    }

    .journal-heatmap{margin-top:0;padding-top:24px;border-color:var(--color-border-primary)}
    .journal-heatmap .heatmap-title-icon{display:none}
    .journal-heatmap h3{font-size:16px;font-weight:500;filter:none}
    .journal-heatmap select{padding:6px 10px;border-radius:2px;border:1px solid var(--color-border-primary);font-weight:400}
    .journal-heatmap .stat-card,.journal-heatmap .stat-card:hover{border:0;border-left:1px solid var(--color-border-primary);border-radius:0;background:transparent;padding:4px 16px;backdrop-filter:none;box-shadow:none;transform:none}
    .journal-heatmap .stat-card-icon{display:none}
    .journal-heatmap .stat-card-label{font-size:11px;letter-spacing:0;line-height:1.5}
    .journal-heatmap .stat-card-value{font-size:16px;font-weight:400;line-height:1.5;font-variant-numeric:tabular-nums}
    .journal-heatmap .heatmap-container,.journal-heatmap .heatmap-container:hover{width:100%;padding:24px 20px 16px;border:1px solid var(--color-border-primary);border-radius:3px;background:rgb(var(--color-bg-secondary));box-shadow:none;backdrop-filter:none}
    .journal-heatmap .heatmap-shell{--heatmap-cell:12px;--heatmap-gap:4px}
    .journal-heatmap .heatmap-cell,.journal-heatmap .legend-cell{border-radius:1px}
    .journal-heatmap .heatmap-cell.active:hover,.journal-heatmap .heatmap-cell:not(.active):not(.future):not(.outside):hover{transform:none;box-shadow:none;filter:brightness(1.15)}
    .journal-heatmap .month-label,.journal-heatmap .weekday-labels,.journal-heatmap .legend-text{color:rgb(var(--color-text-tertiary));opacity:1}
    /* タイトルアイコン */
    .heatmap-title-icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 2rem;
        height: 2rem;
        border-radius: 8px;
        background: rgba(var(--heatmap-rgb), 0.15);
        border: 1px solid rgba(var(--heatmap-rgb), 0.25);
        color: rgba(var(--heatmap-rgb), 1);
        flex-shrink: 0;
        transition: background 0.3s ease;
    }

    /* 統計カード */
    .stat-card {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        padding: 0.5rem 0.875rem;
        border-radius: 10px;
        border: 1px solid rgba(var(--heatmap-rgb), 0.2);
        background: linear-gradient(
            135deg,
            rgba(var(--heatmap-rgb), 0.08) 0%,
            rgba(var(--heatmap-rgb), 0.04) 100%
        );

        transition: all 0.2s ease;
    }

    .stat-card:hover {
        border-color: rgba(var(--heatmap-rgb), 0.35);
        background: linear-gradient(
            135deg,
            rgba(var(--heatmap-rgb), 0.14) 0%,
            rgba(var(--heatmap-rgb), 0.07) 100%
        );
        transform: translateY(-1px);
        box-shadow: 0 4px 12px rgba(var(--heatmap-rgb), 0.12);
    }

    .stat-card-icon {
        width: 1.25rem;
        height: 1.25rem;
        flex-shrink: 0;
        color: rgb(var(--heatmap-rgb));
        opacity: 0.8;
    }

    .stat-card-label {
        font-size: 0.65rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgb(var(--color-text-tertiary));
        font-weight: 500;
        line-height: 1;
    }

    .stat-card-value {
        margin-top: 0.2rem;
        font-size: 0.85rem;
        font-weight: 700;
        color: rgb(var(--color-text-primary));
        line-height: 1.2;
    }

    /* ヒートマップコンテナ */
    .heatmap-container {
        width: fit-content;
        max-width: 100%;
        margin-inline: auto;
        box-sizing: border-box;
        border-radius: 10px;
        border: 1px solid var(--color-border-primary);
        background: rgb(var(--color-bg-secondary));
        padding: 1rem;
    }

    :global(html[data-theme="light"]) [data-heatmap-level="0"] {
        background-color: #e7ecf4 !important;
    }

    /* ヒートマップシェル */
    .heatmap-shell {
        --heatmap-cell: 11px;
        --heatmap-gap: 3px;
        min-width: calc(
            (var(--heatmap-cell) + var(--heatmap-gap)) * var(--heatmap-weeks) + 2rem
        );
    }

    .heatmap-months {
        display: grid;
        column-gap: var(--heatmap-gap);
        margin-left: 2rem;
        min-height: 1.2rem;
        margin-bottom: 0.25rem;
    }

    .month-label {
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        font-size: 0.67rem;
        font-weight: 600;
        line-height: 1rem;
        letter-spacing: 0.03em;
        color: rgb(var(--color-text-tertiary));
    }

    .heatmap-body {
        display: grid;
        grid-template-columns: 1.75rem 1fr;
        gap: 0.4rem;
        align-items: start;
    }

    .weekday-labels {
        display: grid;
        grid-template-rows: repeat(7, var(--heatmap-cell));
        gap: var(--heatmap-gap);
        color: rgb(var(--color-text-tertiary));
        font-size: 0.63rem;
        font-weight: 500;
        line-height: var(--heatmap-cell);
        text-align: right;
        user-select: none;
    }

    .heatmap-grid {
        display: grid;
        grid-template-rows: repeat(7, var(--heatmap-cell));
        gap: var(--heatmap-gap);
    }

    /* セル共通 */
    .heatmap-cell,
    .legend-cell {
        border-radius: 2px;
    }

    .heatmap-cell {
        width: var(--heatmap-cell);
        height: var(--heatmap-cell);
        cursor: default;
        transition:
            transform 0.12s ease,
            box-shadow 0.12s ease,
            filter 0.12s ease;
        position: relative;
    }

    /* アクティブセル（プレイ記録あり）のホバー */
    .heatmap-cell.active:hover {
        transform: scale(1.35);
        box-shadow:
            0 0 8px rgba(var(--heatmap-rgb), 0.5),
            0 2px 6px rgba(0, 0, 0, 0.3);
        z-index: 10;
        filter: brightness(1.15);
    }

    /* 非アクティブセルのホバー */
    .heatmap-cell:not(.active):not(.future):not(.outside):hover {
        transform: scale(1.2);
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.2);
        z-index: 10;
    }

    .heatmap-cell:focus-visible {
        outline: 2px solid rgb(var(--color-text-primary));
        outline-offset: 1px;
        scroll-margin: 8px;
        z-index: 11;
    }

    /* 今日のセル */
    .heatmap-cell.today:not(:focus-visible) {
        outline: 2px solid rgba(var(--heatmap-rgb), 0.9);
        outline-offset: 1px;
        border-radius: 2px;
    }

    /* 未来のセル */
    .heatmap-cell.future {
        cursor: default;
    }

    .heatmap-cell.outside {
        cursor: default;
    }

    .heatmap-footer {
        color: rgb(var(--color-text-tertiary));
    }

    /* 凡例 */
    .legend-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
    }

    .legend-text {
        font-size: 0.67rem;
        color: rgb(var(--color-text-tertiary));
        font-weight: 500;
        user-select: none;
    }

    .legend-cells {
        display: flex;
        align-items: center;
        gap: 3px;
    }

    .legend-cell {
        display: inline-block;
        width: 9px;
        height: 9px;
        transition: transform 0.15s ease;
    }

    .legend-cell:hover {
        transform: scale(1.3);
    }
</style>
