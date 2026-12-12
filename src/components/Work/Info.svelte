<script lang="ts">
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
    let memoPending = false;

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
        const shouldRender = page === "memo" && !!memoValue.trim();
        memoPending = shouldRender;
        renderedMemoHtml = "";
        if (shouldRender) {
            import("@/lib/markdown")
                .then(({ parseMarkdown }) => {
                    if (requestId === markdownRequestId) {
                        renderedMemoHtml = parseMarkdown(memoValue);
                    }
                })
                .catch((error) => {
                    console.error("Failed to render memo markdown", error);
                    if (requestId === markdownRequestId) {
                        renderedMemoHtml = "";
                    }
                })
                .finally(() => {
                    if (requestId === markdownRequestId) memoPending = false;
                });
        }
    }

    $: seiyaUrlPromise = work
        ? seiya.getUrl(work.name).catch((error) => {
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
</script>

{#if work && work.id && element}
<div data-detail-page={page} id={`work-panel-${work.id}`} role="tabpanel" aria-labelledby={`work-tab-${work.id}-${page}`} tabindex="0">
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
                                    説明文は未取得です。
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
                                    {work.statistics.median}
                                </div>
                            </div>
                            <div class="flex items-center justify-between px-5 py-3.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5 group">
                                <div class="flex items-center gap-2">
                                    <div class="i-material-symbols-bar-chart-rounded w-4 h-4 text-text-tertiary group-hover:text-text-secondary transition-colors" />
                                    <div class="text-[11px] tracking-widest text-text-tertiary uppercase">データ数</div>
                                </div>
                                <div class="text-body2 text-text-primary font-bold truncate min-w-0 drop-shadow-sm">
                                    {work.statistics.count}件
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
        <section
            id="work-record"
            class="rounded-xl border border-black/10 dark:border-white/10 bg-bg-primary/30 backdrop-blur-md shadow-md p-5 lg:p-7"
            aria-label="プレイ記録"
        >
            <PlayHeatmap {element} {journal} />
            <div class="record-summary">
                <section>
                    <h2 id="work-record-title">自分の記録</h2>
                    <dl>
                        {#each recordRows as row (row.label)}
                            <div><dt>{row.label}</dt><dd>{row.value}</dd></div>
                        {/each}
                    </dl>
                </section>
                <section>
                    <h2>コミュニティ統計</h2>
                    <dl>
                        <div><dt>平均プレイ時間</dt><dd>{work.statistics.playTime || "—"}</dd></div>
                        <div><dt>中央値</dt><dd>{work.statistics.median ?? "—"}</dd></div>
                        <div><dt>データ数</dt><dd>{work.statistics.count}件</dd></div>
                    </dl>
                </section>
            </div>
        </section>
    {:else if page === "memo"}
        <section
            id="work-memo"
            class="rounded-xl border border-black/10 dark:border-white/10 bg-bg-primary/30 backdrop-blur-md shadow-md p-5 lg:p-7 transition-all duration-300"
            aria-labelledby="work-memo-title"
        >
            <header class="memo-tools">
                <h2 id="work-memo-title">メモ</h2>
                <a href={memoPath(work.id, element.gamename)} use:link>
                    <span class="i-material-symbols-edit-outline-rounded" aria-hidden="true" />
                    {currentMemoValue.trim() ? "メモを編集" : "メモを書く"}
                </a>
            </header>
            {#if memoPending}
                <p class="memo-placeholder" role="status">メモを読み込み中…</p>
            {:else if renderedMemoHtml}
                <!-- svelte-ignore a11y-click-events-have-key-events -->
                <!-- svelte-ignore a11y-no-static-element-interactions -->
                <!-- svelte-ignore svelte/no-at-html-tags -->
                <div class="markdown-body" on:click={handleMarkdownClick}>
                    {@html renderedMemoHtml}
                </div>
            {:else if currentMemoValue.trim()}
                <p class="memo-source">{currentMemoValue}</p>
            {:else}
                <p class="memo-placeholder">次に遊ぶときのために、セーブ位置や気になったことを残せます。</p>
            {/if}
        </section>
    {:else if page === "screenshots"}
        <section
            id="work-screenshots"
            class="rounded-xl border border-black/10 dark:border-white/10 bg-bg-primary/30 backdrop-blur-md shadow-md p-5 lg:p-7"
            aria-label="スクリーンショット"
        >
            {#key work.id}
                <ScreenshotGallery gameId={work.id} />
            {/key}
        </section>
    {/if}
</div>
{/if}

<style>
    .record-summary {
        display: flex;
        flex-wrap: wrap;
        gap: 24px;
        margin-top: 24px;
        font-variant-numeric: tabular-nums;
    }
    .record-summary section:first-child { flex: 4 1 480px; }
    .record-summary section:last-child { flex: 3 1 360px; }
    .record-summary section { border-top: 1px solid var(--color-border-primary); padding-top: 20px; }
    .record-summary h2 { font-size: 15px; font-weight: 600; margin-bottom: 14px; }
    .record-summary dl { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
    .record-summary section:last-child dl { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .record-summary dt { color: rgb(var(--color-text-tertiary)); font-size: 12px; }
    .record-summary dd { margin-top: 5px; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
    @media (max-width: 550px) {
        .record-summary dl { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .memo-tools {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding-bottom: 16px;
        border-bottom: 1px solid var(--color-border-primary);
        color: rgb(var(--color-text-primary));
    }
    .memo-tools h2 { font-size: 18px; font-weight: 650; }
    .memo-tools a {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 0 14px;
        min-height: 36px;
        border: 1px solid var(--color-border-primary);
        background: rgb(var(--color-bg-secondary));
        border-radius: 7px;
        font-size: 14px;
        font-weight: 600;
    }
    .memo-tools a:hover { background: rgb(var(--color-bg-tertiary)); }
    .memo-tools a:focus-visible { outline: 2px solid rgb(var(--color-text-link)); outline-offset: 2px; }
    .memo-tools span { font-size: 17px; }
    .memo-placeholder { padding: 32px 0; color: rgb(var(--color-text-secondary)); line-height: 1.8; }
    .memo-source { white-space: pre-wrap; }
    #work-memo .markdown-body, .memo-source {
        max-width: 52rem;
        margin: 0 auto;
        padding: 28px 0;
        overflow-wrap: anywhere;
        font-size: 15px;
        line-height: 1.95;
    }
    #work-memo .markdown-body :global(> :first-child) { margin-top: 0; }
</style>
