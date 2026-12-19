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
    import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
    import { onDestroy } from "svelte";
    import { withRequestTimeout } from "@/lib/requestTimeout";
    import { loadImageWithTimeout } from "@/lib/imageLoading";
    import { theme } from "@/store/theme";
    import { channels, getWorkPalette } from "./workPalette";

    export let element: CollectionElement | null = null;
    export let isTotalHeatmap = false;
    export let journal = false;
    export let totalPlayTimes: CollectionElementDailyPlayTime[] = [];
    export let pending = false;
    export let dailyDataUnavailable = false;
    export let baseColor: RgbColor = fallbackHeatmapColor;

    let dailyPlayTimes: CollectionElementDailyPlayTime[] = [];
    let isLoading = true;
    let hasLoadError = false;
    let loadedElementId: number | null = null;
    let loadedPlayTimeVersion = "";
    let chooseInitialYear = true;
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
        chooseInitialYear = true;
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
            // Keep a manually selected year on subsequent play-time refreshes.
            if (chooseInitialYear && !journal && !isTotalHeatmap) {
                const today = new Date();
                let latestYear = 0;
                for (const row of rows) {
                    if (row.playTimeSeconds <= 0) continue;
                    const date = parseLocalDateKey(row.playDate);
                    if (date && date <= today) latestYear = Math.max(latestYear, date.getFullYear());
                }
                selectedYear = latestYear || today.getFullYear();
                chooseInitialYear = false;
            }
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
    let hoveredLabel = "";
    $: selectedDay = selectedDate ? heatmap.days.find(day => day.date === selectedDate && day.seconds > 0) : undefined;
    $: entryDay = selectedDay ?? latestActiveDay ?? heatmap.days.find(day => day.isToday)
        ?? heatmap.days.find(day => !day.isOutsideRange);

    function focusDay(event: FocusEvent) {
        if (!(event.target instanceof HTMLElement)) return;
        const day = heatmap.days[Number(event.target.dataset.dayIndex)];
        if (!day || day.isOutsideRange) return;
        entryDay = day;
        hoveredLabel = "";
        focusedLabel = event.target.getAttribute("aria-label") ?? "";
    }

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
        const next = grid.querySelector<HTMLElement>(`[data-day-index="${target}"]`);
        if (!next) return;
        hoveredLabel = "";
        next.focus({ preventScroll: true });
        next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }

    const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
    const legendLevels = [0, 1, 2, 3, 4, 5];

    function groupMonths(days: PlayHeatmapDay[]) {
        const groups = Array.from({ length: 12 }, (_, i) => ({
            label: `${i + 1}月`, days: [] as PlayHeatmapDay[], seconds: 0,
        }));
        for (const day of days) {
            if (day.isOutsideRange) continue;
            const group = groups[Number(day.date.slice(5, 7)) - 1];
            group.days.push(day);
            group.seconds += day.seconds;
        }
        return groups;
    }
    $: months = groupMonths(heatmap.days);
    $: busy = pending || isLoading;
    function hoverDay(event: PointerEvent) {
        if (event.target instanceof HTMLElement) {
            hoveredLabel = event.target.dataset.dayIndex ? event.target.getAttribute("aria-label") ?? "" : "";
        }
    }

    onDestroy(() => {
        playTimeRequestId += 1;
        colorRequestId += 1;
    });
</script>

<section
    class="play-heatmap"
    class:journal-heatmap={journal}
    class:history-heatmap={!!onPickDate || pending}
    aria-labelledby="work-play-heatmap-title"
    aria-busy={busy}
    style:--heatmap-rgb={baseColorText}
>
    <div class="heatmap-header">
        <div class="heatmap-heading">
            <h3 id="work-play-heatmap-title">
                <LibraryIcon name="calendar" size={18} />
                {isTotalHeatmap && !onPickDate && !pending ? "全体のアクティビティ" : "プレイヒートマップ"}
            </h3>
            {#if journal}<span class="journal-description">{isTotalHeatmap ? "すべてのゲーム" : "このゲーム"}の日別記録</span>{/if}
            <select aria-label="表示期間" bind:value={selectedYear} disabled={busy}
                on:change={() => { hoveredLabel = focusedLabel = ""; }}>
                {#each availableYears as year (year)}
                    <option value={year}>{year}年</option>
                {/each}
            </select>
        </div>
        <dl class="heatmap-summary">
            <div><dt>記録日</dt><dd>{busy || isDailyDataUnavailable ? "—" : heatmap.activeDays + "日"}</dd></div>
            <div><dt>最新記録</dt><dd>{busy || isDailyDataUnavailable ? "—" : latestActiveDayText}</dd></div>
            {#if onPickDate || pending}
                <div><dt>年合計</dt><dd>{busy || isDailyDataUnavailable ? "—" : formatPlayTime(heatmap.totalSeconds)}</dd></div>
            {:else}
                <div><dt>最長連続</dt><dd>{busy || isDailyDataUnavailable ? "—" : heatmap.longestStreakDays + "日"}</dd></div>
            {/if}
        </dl>
    </div>
    <div class="heatmap-container">
        <div
            class="heatmap-months"
            class:pending-calendar={busy}
            role="grid"
            tabindex="-1"
            aria-label="日別プレイ記録"
            on:click={pickDay}
            on:keydown={moveDay}
            on:focusin={focusDay}
            on:focusout={() => focusedLabel = ""}
            on:pointerover={hoverDay}
            on:pointerleave={() => hoveredLabel = ""}
        >
            {#each months as month, m (month.label)}
                {#if m % 3 === 0}
                    <div class="weekday-labels" class:second-half={m === 6} aria-hidden="true">
                        {#each weekdays as day}<span>{day}</span>{/each}
                    </div>
                {/if}
                <div class="heatmap-month" role="row" aria-label={month.label}>
                    <span aria-hidden="true" class="month-label">{month.label}</span>
                    <div class="heatmap-grid" role="presentation">
                        {#if !pending}
                            {#each month.days as day (day.date)}
                                {@const label = getHeatmapDayLabel(day)}
                                <div
                                    class="heatmap-cell"
                                    class:today={day.isToday}
                                    class:future={day.isFuture}
                                    class:active={day.seconds > 0}
                                    data-heatmap-level={day.level}
                                    role="gridcell"
                                    tabindex={entryDay === day ? 0 : -1}
                                    aria-selected={onPickDate && day.seconds > 0 ? selectedDate === day.date : undefined}
                                    data-day-index={day.weekIndex * 7 + day.weekday}
                                    title={label}
                                    aria-label={label}
                                    style:grid-row={day.weekday + 1}
                                    style:background-color={heatmapColorForLevel(displayColor, day.level)}
                                />
                            {/each}
                        {/if}
                    </div>
                    <span class="month-time">{month.seconds ? formatPlayTime(month.seconds) : ""}</span>
                </div>
            {/each}
        </div>
        <div class="heatmap-footer">
            <div class="day-info">
                {#if busy}
                    読み込み中…
                {:else if isDailyDataUnavailable}
                    読み込み失敗
                {:else if hoveredLabel || focusedLabel}
                    {hoveredLabel || focusedLabel}
                {:else if !heatmap.activeDays}
                    {selectedYear}年の記録はありません
                {:else if !isTotalHeatmap}
                    {selectedYear}年 · {heatmap.activeDays}日の記録 · 合計 {formatPlayTime(heatmap.totalSeconds)}
                {:else if onPickDate}
                    {selectedDay ? getHeatmapDayLabel(selectedDay) : "色の付いた日を選ぶと履歴を表示します"}
                {:else}
                    合計 {formatPlayTime(heatmap.totalSeconds)} · 記録日平均 {formatPlayTime(heatmap.totalSeconds / heatmap.activeDays)}
                {/if}
            </div>
            <div class="legend-row">
                <span>少</span>
                {#each legendLevels as level}
                    <span class="legend-cell" data-heatmap-level={level}
                        style:background-color={heatmapColorForLevel(displayColor, level)}></span>
                {/each}
                <span>多</span>
            </div>
        </div>
    </div>
</section>

<style>
    .play-heatmap {
        /* Standalone native views can render before the workspace stylesheet is ready. */
        --heatmap-cell: 11px;
        --heatmap-gap: 2px;
        --heatmap-columns: 3;
        min-width: 0;
        color: rgb(var(--color-text-primary));
        font-variant-numeric: tabular-nums;
    }
    .heatmap-header, .heatmap-heading, h3, .heatmap-summary, .heatmap-summary div,
    .heatmap-footer, .legend-row {
        display: flex;
        align-items: center;
    }
    .heatmap-header, .heatmap-footer {
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 12px;
    }
    .heatmap-header { margin-bottom: 14px; }
    .heatmap-heading { gap: clamp(6px, 2cqw, 12px); flex-wrap: wrap; }
    h3 { gap: 8px; font-size: clamp(15px, 3cqw, 17px); font-weight: 650; }
    h3 :global(svg) { color: var(--highlight, rgb(var(--heatmap-rgb))); }
    select {
        font-size: 13px;
        font-weight: 550;
        padding: 0 8px;
        height: 32px;
        background: var(--detail-surface, rgb(var(--color-bg-secondary)));
        color: rgb(var(--color-text-secondary));
        border: 1px solid var(--detail-edge, var(--color-border-primary));
        border-radius: 7px;
        cursor: pointer;
    }
    select:enabled:hover { background: rgb(var(--color-bg-tertiary)); }
    select:focus-visible { outline: 2px solid rgb(var(--heatmap-rgb)); outline-offset: 2px; }
    .heatmap-summary { flex-wrap: wrap; gap: 8px 0; }
    .heatmap-summary div { gap: 0 8px; align-items: baseline; }
    dt, .heatmap-footer { color: rgb(var(--color-text-tertiary)); font-size: 12px; }
    dd { font-size: 14px; font-weight: 600; }

    .heatmap-container {
        background: var(--detail-surface, rgb(var(--color-bg-secondary)));
        border: 1px solid var(--detail-edge, var(--color-border-primary));
        border-radius: 10px;
        padding: clamp(14px, 2cqw, 26px) clamp(12px, 1.8cqw, 24px) 14px;
    }
    .heatmap-months {
        display: grid;
        grid-template-columns: 20px repeat(var(--heatmap-columns), minmax(0, 1fr));
        row-gap: 18px;
        user-select: none;
    }
    .weekday-labels, .heatmap-grid {
        grid-template-rows: repeat(7, var(--heatmap-cell));
        gap: var(--heatmap-gap);
    }
    .weekday-labels {
        display: var(--axis-display, grid);
        margin-top: 26px;
        font-size: clamp(10px, var(--heatmap-cell), 12px);
        line-height: var(--heatmap-cell);
        color: rgb(var(--color-text-tertiary));
    }
    .heatmap-month { display: grid; justify-items: center; gap: 8px; }
    .month-label { font-size: clamp(12px, 1.4cqw, 14px); font-weight: 550; line-height: 18px; color: rgb(var(--color-text-secondary)); }
    .heatmap-grid { display: grid; grid-auto-flow: column; grid-auto-columns: var(--heatmap-cell); }
    .month-time { font-size: clamp(11px, 1.3cqw, 13px); line-height: 16px; min-height: 16px; white-space: nowrap; color: rgb(var(--color-text-secondary)); }
    .pending-calendar .heatmap-grid {
        width: calc(5 * var(--heatmap-cell) + 4 * var(--heatmap-gap));
        background: rgb(var(--color-bg-tertiary));
        border-radius: 4px;
    }
    .heatmap-cell, .legend-cell { border-radius: min(3px, 22%); }
    [data-heatmap-level="0"] { background-color: rgb(var(--color-bg-tertiary)) !important; }
    .heatmap-cell { height: var(--heatmap-cell); }
    .heatmap-cell.today { outline: 1px solid rgb(var(--heatmap-rgb)); outline-offset: 1px; }
    .history-heatmap .active { cursor: pointer; }
    .heatmap-cell[aria-selected="true"], .heatmap-cell:focus-visible, .heatmap-cell:hover {
        outline: 2px solid rgb(var(--color-text-primary));
        outline-offset: 1px;
        z-index: 1;
    }
    .heatmap-cell:hover:not(:focus-visible):not([aria-selected="true"]) { outline-width: 1px; }
    .heatmap-footer {
        margin-top: 14px;
        padding-top: 12px;
        border-top: 1px solid var(--detail-edge, var(--color-border-primary));
        line-height: 18px;
    }
    .legend-row { gap: 3px; margin-left: auto; font-size: 11px; }
    .legend-cell { width: 10px; height: 10px; }
    .legend-row span:first-child { margin-right: 4px; }
    .legend-row span:last-child { margin-left: 4px; }

    .journal-heatmap { padding-top: 24px; border-top: 1px solid var(--color-border-primary); }
    .journal-description { font-size: 12px; color: rgb(var(--color-text-tertiary)); }
    .journal-heatmap h3 { font-size: 16px; font-weight: 500; }
    .journal-heatmap .heatmap-container, .journal-heatmap select { border-radius: 3px; }
    .journal-heatmap .heatmap-cell, .journal-heatmap .legend-cell { border-radius: 1px; }
</style>
