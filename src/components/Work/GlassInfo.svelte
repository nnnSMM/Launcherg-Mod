<script lang="ts">
    import { tick } from "svelte";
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

    const playStatusOptions: { label: string; value: PlayStatusType }[] = [
        {
            label: playStatusLabel[PlayStatus.Unplayed],
            value: PlayStatus.Unplayed,
        },
        {
            label: playStatusLabel[PlayStatus.Playing],
            value: PlayStatus.Playing,
        },
        {
            label: playStatusLabel[PlayStatus.Cleared],
            value: PlayStatus.Cleared,
        },
        {
            label: playStatusLabel[PlayStatus.Interrupted],
            value: PlayStatus.Interrupted,
        },
    ];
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
        const target = tab.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
        target?.focus({ preventScroll: true });
        // Returning to the overview increases the cover height after the DOM update.
        void tick().then(() => {
            if (target?.matches(":focus")) {
                target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            }
        });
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

    const parsePlayTimeAdjustmentSeconds = (value: string) => {
        const trimmed = value.trim();
        if (!trimmed) return null;

        const parts = trimmed.split(":");
        if (parts.length > 2) return null;

        const hours = Number(parts[0]);
        const minutes = parts.length === 2 ? Number(parts[1]) : 0;
        if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
        if (hours < 0 || minutes < 0) return null;

        return Math.floor(hours) * 3600 + Math.floor(minutes) * 60;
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
        try {
            isAddingUntrackedPlayTime = true;
            const appliedSeconds = await commandAdjustUntrackedPlayTimeSeconds(
                element.id,
                signedSeconds,
            );
            if (appliedSeconds === 0) {
                showInfoToast("プレイ時間はこれ以上減らせません");
                return;
            }

            const playedAt = new Date().toISOString();
            element = {
                ...element,
                firstPlayAt:
                    appliedSeconds > 0 ? element.firstPlayAt ?? playedAt : element.firstPlayAt,
                lastPlayAt: appliedSeconds > 0 ? playedAt : element.lastPlayAt,
                totalPlayTimeSeconds: Math.max(
                    0,
                    element.totalPlayTimeSeconds + appliedSeconds,
                ),
            };
            showInfoToast(
                appliedSeconds > 0
                    ? `プレイ時間を${formatPlayTime(appliedSeconds)}増やしました`
                    : `プレイ時間を${formatPlayTime(-appliedSeconds)}減らしました`,
            );
            playTimeAdjustmentInput = formatAdjustmentInput(parsedSeconds);
            close();
        } catch (e) {
            showErrorToast(e as string);
        } finally {
            isAddingUntrackedPlayTime = false;
        }
    };

    $: currentPlayStatus = element.playStatus;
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
    $: addedTotalPlayTimeText = hasValidAdjustmentSeconds
        ? formatPlayTime(element.totalPlayTimeSeconds + (adjustmentSeconds ?? 0))
        : playTimeText;
    $: subtractedTotalPlayTimeText = hasValidAdjustmentSeconds
        ? formatPlayTime(Math.max(0, element.totalPlayTimeSeconds - (adjustmentSeconds ?? 0)))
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
                            showSelectedBackground={false}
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
                        <APopover let:close focusOptions panelClass="w-80" placement="top">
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
                            <div class="w-80 max-w-[calc(100vw-16px)] p-4">
                                <div class="text-body2 font-semibold text-text-primary">
                                    プレイ時間
                                </div>
                                <div class="mt-3 grid gap-2 text-body3">
                                    <div class="flex items-center justify-between gap-4">
                                        <span class="text-text-tertiary">総プレイ時間</span>
                                        <span class="font-semibold text-text-primary">
                                            {playTimeText}
                                        </span>
                                    </div>
                                    <div class="flex items-center justify-between gap-4">
                                        <span class="text-text-tertiary">初プレイ</span>
                                        <span class="truncate text-right font-medium text-text-secondary">
                                            {formatDateTime(element.firstPlayAt)}
                                        </span>
                                    </div>
                                    <div class="flex items-center justify-between gap-4">
                                        <span class="text-text-tertiary">最終プレイ</span>
                                        <span class="truncate text-right font-medium text-text-secondary">
                                            {formatDateTime(element.lastPlayAt)}
                                        </span>
                                    </div>
                                </div>
                                <div class="mt-4 border-t border-border-primary pt-3">
                                    <div class="text-caption font-semibold text-text-tertiary">
                                        未記録分を調整（時間:分）
                                    </div>
                                    <div class="mt-2 flex items-center gap-2">
                                        <input
                                            bind:value={playTimeAdjustmentInput}
                                            type="text"
                                            aria-label="調整するプレイ時間（時間:分）"
                                            placeholder="例: 2:00"
                                            disabled={isAddingUntrackedPlayTime}
                                            class="h-8 min-w-0 flex-1 rounded border border-border-primary bg-bg-primary px-2 text-body3 font-semibold text-text-primary outline-none transition-colors focus:border-accent-accent disabled:cursor-not-allowed disabled:opacity-60"
                                            on:blur={normalizePlayTimeAdjustmentInput}
                                            on:keydown={(event) => {
                                                if (event.key === "Enter") {
                                                    normalizePlayTimeAdjustmentInput();
                                                }
                                            }}
                                        />
                                        <button
                                            type="button"
                                            disabled={isAddingUntrackedPlayTime}
                                            class="h-8 rounded bg-bg-button px-2.5 text-caption font-semibold text-text-primary transition-colors hover:bg-bg-button-hover disabled:cursor-not-allowed disabled:opacity-60"
                                            on:click={() => adjustUntrackedPlayTime(1, close)}
                                        >
                                            増やす
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isAddingUntrackedPlayTime}
                                            class="h-8 rounded bg-bg-button px-2.5 text-caption font-semibold text-text-primary transition-colors hover:bg-bg-button-hover disabled:cursor-not-allowed disabled:opacity-60"
                                            on:click={() => adjustUntrackedPlayTime(-1, close)}
                                        >
                                            減らす
                                        </button>
                                    </div>
                                    <div class="mt-3 grid grid-cols-2 gap-2">
                                        <div class="flex items-center justify-between gap-3">
                                            <span class="text-caption font-medium text-text-tertiary">増やした後</span>
                                            <span class="text-body3 font-semibold text-text-primary">
                                                {addedTotalPlayTimeText}
                                            </span>
                                        </div>
                                        <div class="flex items-center justify-between gap-3">
                                            <span class="text-caption font-medium text-text-tertiary">減らした後</span>
                                            <span class="text-body3 font-semibold text-text-primary">
                                                {subtractedTotalPlayTimeText}
                                            </span>
                                        </div>
                                    </div>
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
</style>
