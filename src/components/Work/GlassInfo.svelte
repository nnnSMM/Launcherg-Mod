<script lang="ts">
    import Actions from "@/components/Work/Actions.svelte";
    import Info from "@/components/Work/Info.svelte";
    import { PlayStatus, type Work, type CollectionElement } from "@/lib/types";
    import type { PlayStatus as PlayStatusType } from "@/lib/types";
    import { playStatusIcon, playStatusLabel } from "@/lib/playStatus";
    import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
    import Select from "@/components/UI/Select.svelte";
    import APopover from "@/components/UI/APopover.svelte";
    import {
        commandAdjustUntrackedPlayTimeSeconds,
        commandUpdateElementPlayStatus,
    } from "@/lib/command";
    import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
    import { showErrorToast, showInfoToast } from "@/lib/toast";
    import { shouldStickActionBar } from "@/components/Work/stickyActionBar";

    export let work: Work;
    export let element: CollectionElement;
    export let journal = false;

    let stuckWorkId: number | null = null;
    let detailScrollRoot: HTMLElement | null = null;

    $: isActionBarStuck = stuckWorkId === work.id;

    const scrollDetailToTop = () => {
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        detailScrollRoot?.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    };

    const observeActionBarThreshold = (node: HTMLElement, initialWorkId: number) => {
        let currentWorkId = initialWorkId;
        let observer: IntersectionObserver | null = null;
        let observerVersion = 0;
        let observedScrollRoot: HTMLElement | null = null;
        let setupFrameId: number | null = null;
        let isDestroyed = false;

        const createObserver = () => {
            if (!observedScrollRoot) return;

            const version = ++observerVersion;
            observer?.disconnect();
            observer = new IntersectionObserver(
                ([entry]) => {
                    if (isDestroyed || version !== observerVersion || !entry) return;
                    stuckWorkId = shouldStickActionBar(entry) ? currentWorkId : null;
                },
                { root: observedScrollRoot },
            );
            observer.observe(node);
        };

        const setupObserver = () => {
            if (isDestroyed || typeof IntersectionObserver === "undefined") return;

            observedScrollRoot = node.closest<HTMLElement>(".simplebar-content-wrapper");
            if (!observedScrollRoot) {
                stuckWorkId = null;
                setupFrameId = requestAnimationFrame(setupObserver);
                return;
            }

            setupFrameId = null;
            detailScrollRoot = observedScrollRoot;
            createObserver();
        };

        queueMicrotask(setupObserver);

        return {
            update(nextWorkId: number) {
                if (nextWorkId === currentWorkId) return;

                currentWorkId = nextWorkId;
                stuckWorkId = null;
                createObserver();
            },
            destroy() {
                isDestroyed = true;
                observerVersion += 1;
                if (setupFrameId !== null) cancelAnimationFrame(setupFrameId);
                observer?.disconnect();
                if (detailScrollRoot === observedScrollRoot) {
                    detailScrollRoot = null;
                }
            },
        };
    };

    type DetailPage = "overview" | "record" | "memo" | "screenshots";

    const statusIconTone = {
        [PlayStatus.Unplayed]: "color-ui-tertiary",
        [PlayStatus.Playing]: "color-accent-primary",
        [PlayStatus.Cleared]: "color-accent-success",
        [PlayStatus.Interrupted]: "color-accent-warning",
        [PlayStatus.LegacyShelved]: "color-accent-warning",
    };

    const pageTabs: {
        id: DetailPage;
        label: string;
    }[] = [
        {
            id: "overview",
            label: "概要",
        },
        {
            id: "record",
            label: "記録",
        },
        {
            id: "memo",
            label: "メモ",
        },
        {
            id: "screenshots",
            label: "スクリーンショット",
        },
    ];

    const playStatusOptions = [PlayStatus.Unplayed, PlayStatus.Playing, PlayStatus.Cleared, PlayStatus.Interrupted]
        .map(value => ({ value, label: playStatusLabel[value], icon: playStatusIcon[value] }));
    const savedPage = localStorage.getItem("last_active_detail_page") as DetailPage;
    const initialPage: DetailPage = ["overview", "record", "screenshots", "memo"].includes(savedPage)
        ? savedPage
        : "overview";

    let activePage: DetailPage = initialPage;

    function navigateTabs(event: KeyboardEvent, index: number) {
        if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        const count = pageTabs.length;
        const next = event.key === "Home" ? 0
            : event.key === "End" ? count - 1
            : event.key === "ArrowLeft" ? (index + count - 1) % count
            : event.key === "ArrowRight" ? (index + 1) % count : null;
        if (next === null) return;

        event.preventDefault();
        event.stopPropagation();
        activePage = pageTabs[next].id;
        const tab = event.currentTarget as HTMLButtonElement;
        tab.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    }

    $: {
        if (activePage) {
            localStorage.setItem("last_active_detail_page", activePage);
        }
    }
    let isAddingUntrackedPlayTime = false;
    let playTimeAdjustmentInput = "";

    const handlePlayStatusSelect = (
        event: CustomEvent<{ value: string | number }>,
    ) => {
        updatePlayStatus(event.detail.value as PlayStatusType);
    };

    const updatePlayStatus = async (newStatus: PlayStatusType) => {
        if (newStatus === element.playStatus) return;

        try {
            await commandUpdateElementPlayStatus(element.id, newStatus);
            sidebarCollectionElements.updatePlayStatus(element.id, newStatus);
            element = { ...element, playStatus: newStatus };
        } catch (e) {
            showErrorToast(e as string);
        }
    };

    const formatDateTime = (value: string | null | undefined) => {
        if (!value) return "未記録";
        return new Date(value).toLocaleString("ja-JP", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
        });
    };

    const maxPlaySeconds = 2_147_483_647;
    const precisePlayTime = (seconds: number) => {
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        if (!hours) return `${minutes}分`;
        return minutes ? `${hours}時間${minutes}分` : `${hours}時間`;
    };

    const parsePlayTimeAdjustmentSeconds = (value: string) => {
        const trimmed = value.trim().normalize("NFKC");
        if (!/^(?:\d+|\d*:\d{1,2}|\d+:)$/.test(trimmed)) return null;

        const [hours, minutes = "0"] = trimmed.split(":");
        const seconds = Number(hours) * 3600 + Number(minutes) * 60;
        // The adjustment command accepts signed 32-bit seconds.
        return seconds <= maxPlaySeconds ? seconds : null;
    };

    const formatAdjustmentInput = (seconds: number) => {
        const totalMinutes = Math.floor(seconds / 60);
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        return `${hours}:${minutes.toString().padStart(2, "0")}`;
    };

    const normalizePlayTimeAdjustmentInput = () => {
        const seconds = parsePlayTimeAdjustmentSeconds(playTimeAdjustmentInput);
        if (seconds === null) return;
        playTimeAdjustmentInput = formatAdjustmentInput(seconds);
    };

    const adjustUntrackedPlayTime = async (
        direction: 1 | -1,
        close: (_?: unknown) => void,
    ) => {
        if (isAddingUntrackedPlayTime) return;

        const parsedSeconds = parsePlayTimeAdjustmentSeconds(playTimeAdjustmentInput);
        if (parsedSeconds === null || parsedSeconds <= 0) {
            showInfoToast("増やす時間または減らす時間を H:MM 形式で入力してください");
            return;
        }

        const signedSeconds = parsedSeconds * direction;
        const gameId = element.id;
        const totalBefore = element.totalPlayTimeSeconds;
        if (totalBefore + signedSeconds > maxPlaySeconds) return;
        try {
            isAddingUntrackedPlayTime = true;
            const appliedSeconds = await commandAdjustUntrackedPlayTimeSeconds(
                gameId,
                signedSeconds,
            );
            if (gameId !== element.id) return;
            if (appliedSeconds === 0) {
                showInfoToast("プレイ時間はこれ以上減らせません");
                return;
            }

            // Only the cumulative total is corrected. Native play dates belong to sessions.
            if (element.totalPlayTimeSeconds === totalBefore) {
                element = { ...element, totalPlayTimeSeconds: Math.max(0, totalBefore + appliedSeconds) };
            }
            showInfoToast(
                appliedSeconds > 0
                    ? `プレイ時間を${precisePlayTime(appliedSeconds)}増やしました`
                    : `プレイ時間を${precisePlayTime(-appliedSeconds)}減らしました`,
            );
            playTimeAdjustmentInput = formatAdjustmentInput(parsedSeconds);
            close();
        } catch (e) {
            showErrorToast(e as string);
        } finally {
            isAddingUntrackedPlayTime = false;
        }
    };

    $: currentPlayStatus = element.playStatus === PlayStatus.LegacyShelved
        ? PlayStatus.Interrupted : element.playStatus;
    $: currentStatusLabel =
        playStatusLabel[element.playStatus] ?? playStatusLabel[PlayStatus.Unplayed];
    $: currentStatusIcon =
        playStatusIcon[element.playStatus] ?? playStatusIcon[PlayStatus.Unplayed];
    $: currentStatusIconTone =
        statusIconTone[element.playStatus] ?? statusIconTone[PlayStatus.Unplayed];
    $: lastPlayedText = formatLastPlayed(element.lastPlayAt);
    $: playTimeText = formatPlayTime(element.totalPlayTimeSeconds);
    $: adjustmentSeconds = parsePlayTimeAdjustmentSeconds(playTimeAdjustmentInput);
    $: hasValidAdjustmentSeconds = adjustmentSeconds !== null && adjustmentSeconds > 0;
    $: invalidAdjustment = !!playTimeAdjustmentInput.trim() && !hasValidAdjustmentSeconds;
    $: exceedsLimit = element.totalPlayTimeSeconds + (adjustmentSeconds ?? 0) > maxPlaySeconds;
    $: addedTotalPlayTimeText = hasValidAdjustmentSeconds
        ? precisePlayTime(element.totalPlayTimeSeconds + (adjustmentSeconds ?? 0))
        : playTimeText;
    $: subtractedTotalPlayTimeText = hasValidAdjustmentSeconds
        ? precisePlayTime(Math.max(0, element.totalPlayTimeSeconds - (adjustmentSeconds ?? 0)))
        : playTimeText;
</script>

<div
    class="work-information relative z-20 bg-bg-primary/28 border-t border-border-primary p-4 sm:p-6 lg:p-8 shadow-2xl"
    style="backdrop-filter: blur(8px);"
>
    <div
        use:observeActionBarThreshold={work.id}
        class="pointer-events-none h-9 w-full -mb-9"
        aria-hidden="true"
    />
    <div class="max-w-[1440px] mx-auto space-y-8">
        <div
            class={`work-actions ${isActionBarStuck ? "sticky top-1.5" : "relative"} z-50 h-9 min-w-0`}
            aria-label="作品操作"
        >
            <div
                class={`flex items-center ${isActionBarStuck
                    ? "absolute -inset-y-1.5 -left-4 -right-4 border-b border-border-primary bg-bg-primary/90 px-5 shadow-lg backdrop-blur-xl sm:-left-6 sm:-right-6 sm:px-7 lg:-left-8 lg:-right-8 lg:px-10"
                    : "h-full px-1 lg:px-2"}`}
            >
                <Actions
                    id={work.id}
                    sticky={isActionBarStuck}
                    on:scrollToTop={scrollDetailToTop}
                />
                <slot name="secondary-actions" />
            </div>
        </div>
        <div class="min-w-0 px-1 lg:px-2" aria-label="作品情報">
            <div class="work-metrics min-w-0 flex flex-wrap items-center gap-x-6 gap-y-4">
                    <div class="flex min-w-0 items-center gap-3">
                        <Select
                            focusOptions
                            let:open
                            options={playStatusOptions}
                            bind:value={currentPlayStatus}
                            on:select={handlePlayStatusSelect}
                            showSelectedCheck={true}
                            showSelectedBackground
                            popoverPlacement="top"
                            title="プレイ状況を変更"
                        >
                            <button type="button"
                                class="work-metric flex items-center gap-2 rounded-lg text-left"
                                aria-label={`プレイ状況を変更: ${currentStatusLabel}`}
                                aria-expanded={open}
                                title="プレイ状況を変更"
                            >
                                <span class="{currentStatusIcon} h-6 w-6 shrink-0 {currentStatusIconTone}" />
                                <span class="min-w-0">
                                    <span class="metric-label">プレイ状況</span>
                                    <span class="metric-value">{currentStatusLabel}</span>
                                </span>
                                <span class="metric-arrow i-material-symbols-expand-more-rounded" />
                            </button>
                        </Select>
                    </div>
                    <div class="flex min-w-0 items-center gap-3">
                        <APopover let:close focusOptions panelClass="w-80" centered placement="top">
                            <button type="button"
                                slot="button"
                                let:open
                                class="work-metric flex items-center gap-2 rounded-lg text-left"
                                aria-label="プレイ時間の詳細と手動調整"
                                aria-describedby={`work-time-${work.id}`}
                                aria-expanded={open}
                                title="プレイ時間の詳細と手動調整"
                            >
                                <span class="i-material-symbols-timer-outline-rounded h-6 w-6 shrink-0 color-text-tertiary" />
                                <span class="min-w-0">
                                    <span class="metric-label">プレイ時間</span>
                                    <span class="metric-value" id={`work-time-${work.id}`}>{playTimeText}</span>
                                </span>
                                <span class="metric-arrow i-material-symbols-expand-more-rounded" />
                            </button>
                            <div class="time-sheet">
                                <div class="time-summary">
                                    <span>総プレイ時間</span>
                                    <strong>{precisePlayTime(element.totalPlayTimeSeconds)}</strong>
                                </div>
                                <dl>
                                    <dt>初プレイ</dt><dd>{formatDateTime(element.firstPlayAt)}</dd>
                                    <dt>最終プレイ</dt><dd>{formatDateTime(element.lastPlayAt)}</dd>
                                </dl>
                                <label class="adjustment">
                                    未記録分を調整
                                    <span>時間：分</span>
                                    <input
                                        bind:value={playTimeAdjustmentInput}
                                        type="text"
                                        aria-label="調整するプレイ時間（時間:分）"
                                        aria-invalid={invalidAdjustment}
                                        placeholder="例: 2:00"
                                        disabled={isAddingUntrackedPlayTime}
                                        on:blur={normalizePlayTimeAdjustmentInput}
                                        on:keydown={(event) => {
                                            if (event.key === "Enter" && !event.isComposing) normalizePlayTimeAdjustmentInput();
                                        }}
                                    />
                                </label>
                                {#if invalidAdjustment}
                                    <p role="status">1分以上を「2:30」のように入力してください。</p>
                                {/if}
                                <div class="presets" role="group" aria-label="調整する時間を選択">
                                    {#each [15, 30, 60, 120] as minutes}
                                        <button type="button" disabled={isAddingUntrackedPlayTime}
                                            aria-pressed={adjustmentSeconds === minutes * 60}
                                            on:click={() => playTimeAdjustmentInput = formatAdjustmentInput(minutes * 60)}
                                        >{minutes < 60 ? minutes + "分" : minutes / 60 + "時間"}</button>
                                    {/each}
                                </div>
                                <div class="time-actions">
                                    <button type="button" aria-label="減らす"
                                        disabled={!hasValidAdjustmentSeconds || isAddingUntrackedPlayTime || !element.totalPlayTimeSeconds}
                                        on:click={() => adjustUntrackedPlayTime(-1, close)}
                                    >
                                        <span>− 減らす</span>
                                        {#if hasValidAdjustmentSeconds}<small>変更後 {subtractedTotalPlayTimeText}</small>{/if}
                                    </button>
                                    <button type="button" aria-label="増やす"
                                        disabled={!hasValidAdjustmentSeconds || isAddingUntrackedPlayTime || exceedsLimit}
                                        on:click={() => adjustUntrackedPlayTime(1, close)}
                                    >
                                        <span>＋ 増やす</span>
                                        {#if exceedsLimit}<small>上限を超えています</small>{:else if hasValidAdjustmentSeconds}<small>変更後 {addedTotalPlayTimeText}</small>{/if}
                                    </button>
                                </div>
                            </div>
                        </APopover>
                    </div>
                    <div class="work-metric flex min-w-0 items-center gap-2" title={formatDateTime(element.lastPlayAt)}>
                        <span class="i-material-symbols-update-rounded h-6 w-6 shrink-0 color-text-tertiary" />
                        <span class="min-w-0">
                            <span class="metric-label">最終プレイ</span>
                            <span class="metric-value">{lastPlayedText || "未記録"}</span>
                        </span>
                    </div>
            </div>
        </div>

        <div
            class="grid grid-cols-4 border-b border-border-primary"
            aria-label="作品詳細ページ"
            role="tablist"
        >
            {#each pageTabs as tab, index (tab.id)}
                <button
                    type="button"
                    role="tab"
                    id={`work-tab-${work.id}-${tab.id}`}
                    aria-controls={`work-panel-${work.id}`}
                    aria-selected={activePage === tab.id}
                    tabindex={activePage === tab.id ? 0 : -1}
                    on:keydown={(event) => navigateTabs(event, index)}
                    class:border-accent-accent={activePage === tab.id}
                    class:border-transparent={activePage !== tab.id}
                    class:text-text-primary={activePage === tab.id}
                    class:text-text-secondary={activePage !== tab.id}
                    class="inline-flex h-11 w-full min-w-0 cursor-pointer items-center justify-center whitespace-nowrap border-b-2 bg-transparent px-1 text-body3 font-medium transition-colors hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent-accent"
                    on:click={() => (activePage = tab.id)}
                >
                    <span>{tab.label}</span>
                </button>
            {/each}
        </div>

        <Info {work} {element} {journal} page={activePage} />
    </div>
</div>

<style>
    .work-metric {
        padding: 6px 10px;
        font-variant-numeric: tabular-nums;
    }
    button.work-metric {
        cursor: pointer;
        background: transparent;
        transition: background-color 120ms ease;
    }
    button.work-metric:hover, button.work-metric[aria-expanded="true"] {
        background: rgb(var(--color-bg-tertiary), .72);
    }
    .work-metric:focus-visible { outline: 2px solid rgb(var(--color-text-link)); }
    .metric-label, .metric-value {
        display: block;
        white-space: nowrap;
    }
    .metric-label { color: rgb(var(--color-text-tertiary)); font-size: 12px; line-height: 16px; }
    .metric-value { color: rgb(var(--color-text-primary)); font-size: 14px; font-weight: 600; line-height: 20px; margin-top: 2px; }
    .metric-arrow { color: rgb(var(--color-text-tertiary)); width: 16px; height: 16px; }
    [aria-expanded="true"] .metric-arrow { transform: rotate(180deg); }
    .time-sheet {
        padding: 16px;
        font-size: 13px;
        color: rgb(var(--color-text-primary));
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
    }
    .time-summary, .adjustment { display: flex; align-items: baseline; justify-content: space-between; font-weight: 600; }
    .time-summary strong { font-size: 19px; line-height: 1.25; font-weight: 650; }
    .time-sheet dl {
        display: grid; grid-template-columns: auto 1fr; gap: 6px;
        border-bottom: 1px solid var(--color-border-primary); padding: 12px 0 14px; margin: 0 0 14px;
    }
    .time-sheet dt, .adjustment span { color: rgb(var(--color-text-tertiary)); font-size: 12px; font-weight: 500; }
    .time-sheet dd { margin: 0; text-align: right; color: rgb(var(--color-text-secondary)); }
    .adjustment { flex-wrap: wrap; }
    .adjustment input {
        margin-top: 9px; width: 100%; padding: 6px 10px; min-height: 38px;
        background: rgb(var(--color-bg-primary)); color: inherit; font-size: 15px;
        border: 1px solid var(--color-border-primary); border-radius: 7px; outline: none;
    }
    .adjustment input:focus { border-color: rgb(var(--color-text-link)); box-shadow: 0 0 0 2px rgba(var(--color-accent-primary), .14); }
    .adjustment input[aria-invalid=true] { border-color: rgb(var(--color-accent-error)); }
    .time-sheet p { font-size: 12px; margin: 8px 0 0; color: rgb(var(--color-text-secondary)); }
    .presets, .time-actions { display: grid; gap: 6px; grid-template-columns: repeat(4, 1fr); margin-top: 8px; }
    .time-sheet button { border-radius: 7px; font-weight: 550; color: rgb(var(--color-text-primary)); background: rgb(var(--color-bg-tertiary)); }
    .presets button { font-size: 12px; min-height: 30px; color: rgb(var(--color-text-secondary)); }
    .time-sheet button:enabled:hover { background: rgb(var(--color-bg-button-hover)); }
    .presets button[aria-pressed=true] { color: var(--highlight, rgb(var(--color-text-link))); background: var(--selection, rgba(var(--color-accent-primary), .16)); }
    .time-actions { grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 16px; }
    .time-actions button { display: grid; align-content: center; gap: 2px; min-height: 54px; padding: 6px; }
    .time-actions small { font-size: 11px; font-weight: 500; }
    .time-actions button:last-child { color: white; background: var(--action, rgb(var(--color-accent-primary))); }
    .time-actions button:last-child:enabled:hover { background: var(--action-hover, rgb(var(--color-accent-primary-hover))); }
    .time-sheet button:disabled { opacity: .54; }
</style>
