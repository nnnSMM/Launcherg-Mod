<script lang="ts">
    import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
    import { link } from "svelte-spa-router";
    import { PlayStatus, type CollectionElement, type Work } from "@/lib/types";
    import { playStatusLabel } from "@/lib/playStatus";
    import { seiya } from "@/store/seiya";
    import LinkToSidebar from "@/components/Work/LinkToSidebar.svelte";
    import Detail from "@/components/Work/Detail.svelte";
    import ScreenshotGallery from "@/components/Work/ScreenshotGallery.svelte";
    import PlayHeatmap from "@/components/Work/PlayHeatmap.svelte";
    import { formatLastPlayed, formatPlayTime, handleMarkdownClick } from "@/lib/utils";
    import { memo } from "@/store/memoState";
    import { reportError } from "@/lib/errors";
    import { memoPath } from "@/lib/routeHelper";


    export let work: Work;
    export let element: CollectionElement;
    export let journal = false;
    export let page: "overview" | "record" | "memo" | "screenshots" =
        "overview";
    let markdownRequestId = 0;
    let renderedMemoHtml = "";

    $: if (work && work.id) {
        if (!$memo.find((v) => v.workId === work.id)) {
            const localVal = localStorage.getItem(`smde_memo-${work.id}`) || "";
            memo.update((memos) => [
                ...memos.filter((m) => m.workId !== work.id),
                { workId: work.id, value: localVal, lastModified: "local" }
            ]);
        }
    }

    $: currentMemoValue = $memo.find((v) => v.workId === work.id)?.value ?? "";

    $: {
        const memoValue = currentMemoValue;
        const requestId = ++markdownRequestId;
        renderedMemoHtml = "";
        if (page === "memo" && memoValue.trim()) {
            import("@/lib/markdown")
                .then(({ parseMarkdown }) => {
                    if (requestId === markdownRequestId) {
                        renderedMemoHtml = parseMarkdown(memoValue);
                    }
                })
                .catch((error) => {
                    console.error("Failed to render memo markdown", error);
                });
        }
    }

    $: overviewTitle = page === "overview" ? work?.name : "";
    $: seiyaUrlPromise = overviewTitle
        ? seiya.getUrl(overviewTitle).catch((error) => {
            reportError("work.seiyaUrl", error);
            return "";
        })
        : Promise.resolve("");

    const formatDate = (value: string | null | undefined) => {
        if (!value) return "未記録";
        return new Date(value).toLocaleDateString("ja-JP");
    };

    const normalizeDescription = (value: string | null | undefined) =>
        value?.trim() ?? "";

    $: recordRows = element
        ? [
        {
            label: "総プレイ時間",
            value: formatPlayTime(element.totalPlayTimeSeconds),
        },
        {
            label: "初プレイ",
            value: formatDate(element.firstPlayAt),
        },
        {
            label: "最終プレイ",
            value: formatLastPlayed(element.lastPlayAt) || formatDate(element.lastPlayAt),
        },
        {
            label: "プレイ状況",
            value: playStatusLabel[element.playStatus] ?? playStatusLabel[PlayStatus.Unplayed],
        },
    ]
        : [];

    $: overviewBrand = work?.brandName || element?.brandname || "ブランド未登録";
    $: overviewDescription = normalizeDescription(work?.description);
    $: median = work?.detailStatus ? "—" : work?.statistics.median;
    $: ratingCount = work?.detailStatus ? "—" : work?.statistics.count + "件";
</script>

{#if work && work.id && element}
<div class:detail-page={page !== "overview"} data-detail-page={page} id={`work-panel-${work.id}`} role="tabpanel" aria-labelledby={`work-tab-${work.id}-${page}`} tabindex="0">
    {#if page === "overview"}
        <div class="rounded-xl border border-black/10 dark:border-white/10 bg-bg-primary/30 backdrop-blur-md shadow-md overflow-hidden relative">
            <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.48fr)] lg:divide-x divide-black/10 dark:divide-white/10">
                <!-- 左カラム: 説明文 + 外部リンク -->
                <div class="min-w-0 flex flex-col">
                    <section
                        id="work-overview"
                        class="flex flex-col h-full"
                        aria-labelledby="work-overview-title"
                    >
                        <!-- ヘッダー（見出しとリンク） -->
                        <div class="px-5 py-4 border-b border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-4 bg-black/5 dark:bg-white/5">
                            <h2 id="work-overview-title" class="text-h3 text-text-primary font-bold flex items-center gap-2 drop-shadow-sm">
                                <div class="i-material-symbols-auto-stories-outline-rounded w-5 h-5 color-ui-tertiary" />
                                ストーリー
                            </h2>
                            <!-- 外部リンク -->
                            <div class="flex flex-wrap items-center gap-2">
                                {#if work.officialHomePage}
                                <a
                                    href={work.officialHomePage}
                                    on:click={handleMarkdownClick}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="inline-flex items-center gap-1.5 rounded border border-black/10 dark:border-white/10 bg-black/5 dark:bg-white/5 backdrop-blur-sm px-2.5 py-1 text-caption font-medium text-text-primary transition-all hover:-translate-y-0.5 hover:bg-black/10 dark:hover:bg-white/15 hover:shadow-lg focus-visible:ring-2 focus-visible:ring-accent-accent"
                                >
                                    <div class="i-material-symbols-open-in-new w-3.5 h-3.5 opacity-80" />
                                    公式サイト
                                </a>
                                {/if}
                                <a
                                    href={`https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=${work.id}`}
                                    on:click={handleMarkdownClick}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="inline-flex items-center gap-1.5 rounded border border-black/10 dark:border-white/10 bg-black/5 dark:bg-white/5 backdrop-blur-sm px-2.5 py-1 text-caption font-medium text-text-primary transition-all hover:-translate-y-0.5 hover:bg-black/10 dark:hover:bg-white/15 hover:shadow-lg focus-visible:ring-2 focus-visible:ring-accent-accent"
                                >
                                    <div class="i-material-symbols-open-in-new w-3.5 h-3.5 opacity-80" />
                                    エロゲー批評空間
                                </a>
                                {#await seiyaUrlPromise then url}
                                  {#if url}
                                    <a
                                        href={url}
                                        on:click={handleMarkdownClick}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="inline-flex items-center gap-1.5 rounded border border-black/10 dark:border-white/10 bg-black/5 dark:bg-white/5 backdrop-blur-sm px-2.5 py-1 text-caption font-medium text-text-primary transition-all hover:-translate-y-0.5 hover:bg-black/10 dark:hover:bg-white/15 hover:shadow-lg focus-visible:ring-2 focus-visible:ring-accent-accent"
                                    >
                                        <div class="i-material-symbols-open-in-new w-3.5 h-3.5 opacity-80" />
                                        誠也の部屋
                                    </a>
                                  {/if}
                                {/await}
                            </div>
                        </div>

                        <!-- 説明文 -->
                        <div class="p-5 lg:p-7 flex-1">
                            {#if overviewDescription}
                                <p class="text-[15px] leading-8 tracking-wide text-text-primary/90 whitespace-pre-wrap break-words drop-shadow-sm">
                                    {overviewDescription}
                                </p>
                            {:else}
                                <p class="text-[13px] tracking-wide text-text-tertiary">
                                    {work.detailStatus === "loading" ? "作品情報を取得中…"
                                        : work.detailStatus === "unavailable" ? "作品情報を取得できませんでした。"
                                        : "説明文は未取得です。"}
                                </p>
                            {/if}
                        </div>
                    </section>
                </div>

                <!-- 右カラム: スタット + 詳細情報 -->
                <div class="min-w-0 flex flex-col divide-y divide-black/10 dark:divide-white/10">
                    <!-- スタット情報 -->
                    <section aria-label="作品情報">
                        <div class="divide-y divide-black/10 dark:divide-white/10">
                            <div class="flex items-center justify-between px-5 py-3.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5 group">
                                <div class="flex items-center gap-2">
                                    <div class="i-material-symbols-storefront-outline w-4 h-4 text-text-tertiary group-hover:text-text-secondary transition-colors" />
                                    <div class="text-[11px] tracking-widest text-text-tertiary uppercase">ブランド</div>
                                </div>
                                <div class="text-body2 text-text-primary font-bold truncate min-w-0 drop-shadow-sm">
                                    <LinkToSidebar value={work.brandName} />
                                </div>
                            </div>
                            <div class="flex items-center justify-between px-5 py-3.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5 group">
                                <div class="flex items-center gap-2">
                                    <div class="i-material-symbols-calendar-month-outline-rounded w-4 h-4 text-text-tertiary group-hover:text-text-secondary transition-colors" />
                                    <div class="text-[11px] tracking-widest text-text-tertiary uppercase">発売日</div>
                                </div>
                                <div class="text-body2 text-text-primary font-bold truncate min-w-0 drop-shadow-sm">
                                    {work.sellday || element.sellday || "未登録"}
                                </div>
                            </div>
                            <div class="flex items-center justify-between px-5 py-3.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5 group">
                                <div class="flex items-center gap-2">
                                    <div class="i-material-symbols-hourglass-outline-rounded w-4 h-4 text-text-tertiary group-hover:text-text-secondary transition-colors" />
                                    <div class="text-[11px] tracking-widest text-text-tertiary uppercase">平均時間</div>
                                </div>
                                <div class="text-body2 text-text-primary font-bold truncate min-w-0 drop-shadow-sm">
                                    {work.statistics.playTime}
                                </div>
                            </div>
                            <div class="flex items-center justify-between px-5 py-3.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5 group">
                                <div class="flex items-center gap-2">
                                    <div class="i-material-symbols-bar-chart-rounded w-4 h-4 text-text-tertiary group-hover:text-text-secondary transition-colors" />
                                    <div class="text-[11px] tracking-widest text-text-tertiary uppercase">中央値</div>
                                </div>
                                <div class="text-body2 text-text-primary font-bold truncate min-w-0 drop-shadow-sm">
                                    {median}
                                </div>
                            </div>
                            <div class="flex items-center justify-between px-5 py-3.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5 group">
                                <div class="flex items-center gap-2">
                                    <div class="i-material-symbols-bar-chart-rounded w-4 h-4 text-text-tertiary group-hover:text-text-secondary transition-colors" />
                                    <div class="text-[11px] tracking-widest text-text-tertiary uppercase">データ数</div>
                                </div>
                                <div class="text-body2 text-text-primary font-bold truncate min-w-0 drop-shadow-sm">
                                    {ratingCount}
                                </div>
                            </div>
                        </div>
                    </section>

                    <!-- 詳細情報（クリエイター等） -->
                    <section
                        class="p-5 lg:p-7 min-w-0 bg-black/5 dark:bg-white/5"
                        aria-labelledby="work-creators-title"
                    >
                        <h2 id="work-creators-title" class="text-h3 text-text-primary font-bold mb-5 flex items-center gap-2 drop-shadow-sm">
                            <div class="i-material-symbols-info-outline-rounded w-5 h-5 color-ui-tertiary" />
                            詳細情報
                        </h2>
                        <Detail {work} />
                    </section>
                </div>
            </div>
        </div>
    {:else if page === "record"}
        <section id="work-record" aria-labelledby="work-record-title">
            <header class="detail-heading">
                <h2 id="work-record-title"><LibraryIcon name="history" size={20} />プレイ記録</h2>
            </header>
            <dl class="record-totals">
                {#each recordRows as row (row.label)}
                    <div>
                        <dt>{row.label}</dt>
                        <dd>{row.value}</dd>
                    </div>
                {/each}
            </dl>
            <PlayHeatmap {element} {journal} />
            <section class="community" aria-labelledby="work-community-title">
                <h3 id="work-community-title">コミュニティ統計</h3>
                <dl>
                    <div><dt>平均プレイ時間</dt><dd>{work.statistics.playTime}</dd></div>
                    <div><dt>中央値</dt><dd>{median}</dd></div>
                    <div><dt>データ数</dt><dd>{ratingCount}</dd></div>
                </dl>
            </section>
        </section>
    {:else if page === "memo"}
        <section id="work-memo" aria-labelledby="work-memo-title">
            <header class="detail-heading">
                <h2 id="work-memo-title"><LibraryIcon name="note" size={20} />メモ</h2>
                <a href={memoPath(work.id, element.gamename)} use:link class="detail-action">
                    <LibraryIcon name="pencil" size={16} />
                    {currentMemoValue.trim() ? "メモを編集" : "メモを書く"}
                </a>
            </header>
            {#if renderedMemoHtml}
                <!-- svelte-ignore a11y-click-events-have-key-events -->
                <!-- svelte-ignore a11y-no-static-element-interactions -->
                <!-- svelte-ignore svelte/no-at-html-tags -->
                <div class="memo-content markdown-body" on:click={handleMarkdownClick}>
                    {@html renderedMemoHtml}
                </div>
            {:else if currentMemoValue.trim()}
                <div class="memo-content raw-memo">{currentMemoValue}</div>
            {:else}
                <div class="detail-empty">
                    <LibraryIcon name="note" size={28} />
                    <p>まだメモはありません</p>
                    <span>感想や次に遊ぶときの目印を残せます。</span>
                </div>
            {/if}
        </section>
    {:else if page === "screenshots"}
        <section id="work-screenshots" aria-label="スクリーンショット">
            <ScreenshotGallery gameId={work.id} />
        </section>
    {/if}
</div>
{/if}

<style>
    .detail-page {
        --detail-surface: color-mix(in srgb, var(--highlight, rgb(var(--color-text-link))) 3%, rgb(var(--color-bg-secondary)));
        --detail-edge: color-mix(in srgb, var(--highlight, rgb(var(--color-text-link))) 10%, var(--color-border-primary));
        min-width: 0;
        color: rgb(var(--color-text-primary));
        font-variant-numeric: tabular-nums;
    }
    .detail-page :global(.detail-heading) {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 12px;
        min-height: 34px;
        margin-bottom: 16px;
    }
    .detail-page :global(.detail-heading h2) {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 18px;
        line-height: 1.45;
        font-weight: 650;
    }
    .detail-page :global(.detail-heading h2 svg), .detail-page :global(.detail-empty svg) {
        color: var(--highlight, rgb(var(--color-text-link)));
    }
    .detail-page :global(.detail-action) {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        min-height: 34px;
        padding: 0 12px;
        font-size: 13px;
        font-weight: 600;
        border-radius: 8px;
        transition: background-color .12s ease;
        color: white;
        background: rgb(var(--work-action, 51, 105, 220));
    }
    .detail-page :global(.detail-action:hover) { background: var(--work-action-hover, #255ac7); }
    .record-totals, .memo-content, .detail-page :global(.detail-empty) {
        background: var(--detail-surface);
        border: 1px solid var(--detail-edge);
        border-radius: 10px;
    }
    .record-totals {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        padding: 18px 0;
        row-gap: 18px;
        margin-bottom: 28px;
    }
    .record-totals > div { padding: 0 clamp(14px, 2vw, 32px); }
    .record-totals > div + div { border-left: 1px solid var(--detail-edge); }
    #work-record dt { font-size: 12px; color: rgb(var(--color-text-tertiary)); }
    #work-record dd { font-weight: 600; overflow-wrap: anywhere; }
    .record-totals dd { margin-top: 5px; font-size: 16px; line-height: 26px; }
    .record-totals > div:first-child dd { color: var(--highlight, rgb(var(--color-text-link))); font-size: 21px; }
    .community, .community dl, .community dl > div {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 8px;
    }
    .community {
        margin-top: 24px;
        padding-top: 20px;
        border-top: 1px solid var(--color-border-primary);
        gap: 14px 32px;
        font-size: 14px;
    }
    .community h3 { font-weight: 600; }
    .community dl { gap: 12px 32px; }
    .memo-content {
        background-color: var(--detail-surface) !important;
        padding: clamp(18px, 2.4vw, 34px);
        font: inherit;
        font-size: 15px;
        line-height: 1.9;
        user-select: text;
        overflow-wrap: anywhere;
        overflow-x: auto;
    }
    .raw-memo { white-space: pre-wrap; }
    .memo-content > :global(:first-child) { margin-top: 0; }
    .memo-content > :global(:last-child) { margin-bottom: 0; }
    .memo-content :global(img) { max-width: 100%; height: auto; border-radius: 7px; }
    .detail-page :global(.detail-empty) {
        display: grid;
        place-items: center;
        align-content: center;
        min-height: 184px;
        gap: 4px;
        padding: 24px 14px;
        text-align: center;
        font-size: 13px;
        color: rgb(var(--color-text-tertiary));
    }
    .detail-page :global(.detail-empty p) {
        margin-top: 9px;
        color: rgb(var(--color-text-primary));
        font-size: 15px;
        font-weight: 600;
    }
    @media (max-width: 880px) {
        .community dl { flex: 1 0 100%; justify-content: space-between; gap: 12px; }
    }
</style>
