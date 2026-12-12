<script lang="ts">
  import { getContext, onDestroy, onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { push } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import GameArtwork from "@/components/Home/GameArtwork.svelte";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import PlayHeatmap from "@/components/Work/PlayHeatmap.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import { commandGetAllCollectionElementDailyPlayTimes } from "@/lib/command";
  import {
    addDays,
    buildPlayHeatmap,
    formatLocalDateKey,
    parseLocalDateKey,
  } from "@/lib/playHeatmap";
  import { mergeDailyPlayTimes } from "@/lib/playHeatmapHelper";
  import { playStatusIcon, playStatusLabel } from "@/lib/playStatus";
  import type {
    CollectionElement,
    CollectionElementDailyPlayTime,
    PlayStatus as PlayStatusType,
  } from "@/lib/types";
  import { PlayStatus } from "@/lib/types";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import { backgroundState } from "@/store/background";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { reportError } from "@/lib/errors";
  export let sectioned = false;
  export let journal = false;
  import PlayHistory from "@/components/Stats/PlayHistory.svelte";
  import { NATIVE_PRESENTATION_CONTEXT } from "@/lib/nativePresentation";
  import { showLibraryAnalysis } from "@/store/pageSession";
  import PlayJournal from "@/components/Stats/PlayJournal.svelte";
  import { theme } from "@/store/theme";

  const nativeView = getContext(NATIVE_PRESENTATION_CONTEXT);
  $: standard = !sectioned && !journal && !nativeView;
  let statsRoot: HTMLDivElement;
  function revealSection(id: string) {
    const section = statsRoot.querySelector<HTMLElement>(`#${id}`);
    section?.scrollIntoView({ block: "start" });
    section?.focus({ preventScroll: true });
  }

  type OverviewCard = {
    label: string;
    value: string;
    caption: string;
  };

  type BarStat = {
    label: string;
    value: number;
    valueText: string;
    percent: number;
  };

  type StreakStats = {
    longest: number;
    recent: number;
    latestDate: string | null;
  };

  $: totalHeatmapColor = sectioned
    ? $theme === "light" ? { r: 24, g: 99, b: 79 } : { r: 151, g: 224, b: 201 }
    : { r: 72, g: 122, b: 249 };
  const now = new Date();
  const statuses = [
    { status: PlayStatus.Unplayed, barClass: "bg-ui-tertiary", softClass: "bg-ui-tertiary/12 text-text-tertiary" },
    { status: PlayStatus.Playing, barClass: "bg-accent-primary", softClass: "bg-accent-primary/12 text-accent-primary" },
    { status: PlayStatus.Cleared, barClass: "bg-accent-success", softClass: "bg-accent-success/12 text-accent-success" },
    { status: PlayStatus.Interrupted, barClass: "bg-accent-warning", softClass: "bg-accent-warning/12 text-accent-warning" },
  ];

  function countStatuses(games: CollectionElement[]) {
    const counts = new Map<PlayStatusType, number>();
    for (const { playStatus } of games) {
      const status = playStatus === PlayStatus.LegacyShelved ? PlayStatus.Interrupted : playStatus;
      counts.set(status, (counts.get(status) ?? 0) + 1);
    }
    return counts;
  }

  const weekdayLabels = ["日", "月", "火", "水", "木", "金", "土"];

  let dailyPlayTimes: CollectionElementDailyPlayTime[] = [];
  let totalPlayTimes: CollectionElementDailyPlayTime[] = [];
  let isDailyStatsLoading = true;
  let hasDailyStatsError = false;
  let dailyStatsRequestId = 0;
  const loading = sidebarCollectionElements.loading;
  const collectionError = sidebarCollectionElements.error;

  const parseDateTime = (value: string | null | undefined) => {
    if (!value) return null;
    const normalized = value.includes("T") ? value : value.replace(" ", "T");
    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? null : date;
  };

  function lastPlayed(games: CollectionElement[]) {
    let latest: CollectionElement | undefined;
    let newest = -Infinity;
    for (const game of games) {
      if (!game.lastPlayAt) continue;
      const time = parseDateTime(game.lastPlayAt)?.getTime() ?? 0;
      if (time > newest) {
        latest = game;
        newest = time;
      }
    }
    return latest;
  }

  const createPercent = (value: number, max: number) =>
    max > 0 ? Math.round((value / max) * 100) : 0;

  const formatDateLabel = (dateKey: string | null) => {
    if (!dateKey) return "記録なし";
    const date = parseLocalDateKey(dateKey);
    return date
      ? date.toLocaleDateString("ja-JP", {
          month: "numeric",
          day: "numeric",
          weekday: "short",
        })
      : dateKey;
  };

  const calculateStreakStats = (
    rows: CollectionElementDailyPlayTime[],
  ): StreakStats => {
    const dates = new Set<string>();
    for (const row of rows) {
      if (row.playTimeSeconds > 0) dates.add(row.playDate.slice(0, 10));
    }
    const activeDates = [...dates].sort();

    let longest = 0;
    let currentRun = 0;
    let previousDate: Date | null = null;

    for (const dateKey of activeDates) {
      const date = parseLocalDateKey(dateKey);
      if (!date) continue;

      const isConsecutive =
        previousDate !== null &&
        formatLocalDateKey(addDays(previousDate, 1)) === dateKey;
      currentRun = isConsecutive ? currentRun + 1 : 1;
      longest = Math.max(longest, currentRun);
      previousDate = date;
    }

    const latestDate = activeDates[activeDates.length - 1] ?? null;
    let recent = 0;
    if (latestDate) {
      let cursor = parseLocalDateKey(latestDate);
      while (cursor && dates.has(formatLocalDateKey(cursor))) {
        recent += 1;
        cursor = addDays(cursor, -1);
      }
    }

    return { longest, recent, latestDate };
  };

  const summarizeDailyTimes = (rows: CollectionElementDailyPlayTime[]) => {
    const totals = new Array(7).fill(0) as number[];
    let thisYearSeconds = 0;
    let thisMonthSeconds = 0;
    for (const { playDate, playTimeSeconds } of rows) {
      const date = parseLocalDateKey(playDate);
      if (!date) continue;
      if (date.getFullYear() === now.getFullYear()) {
        thisYearSeconds += playTimeSeconds;
        if (date.getMonth() === now.getMonth()) thisMonthSeconds += playTimeSeconds;
      }
      if (playTimeSeconds <= 0) continue;
      totals[date.getDay()] += playTimeSeconds;
    }

    const max = Math.max(...totals, 0);
    const weekdayStats = weekdayLabels.map((label, index) => ({
      label,
      value: totals[index],
      valueText: formatPlayTime(totals[index]),
      percent: createPercent(totals[index], max),
    }));
    return { thisMonthSeconds, thisYearSeconds, weekdayStats };
  };

  const buildBucketStats = (labels: string[], limit = 6): BarStat[] => {
    const counts = new Map<string, number>();
    for (const label of labels) {
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }

    const sorted = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0], "ja"))
      .slice(0, limit);
    const max = sorted.reduce((current, [, count]) => Math.max(current, count), 0);

    return sorted.map(([label, count]) => ({
      label,
      value: count,
      valueText: `${count}本`,
      percent: createPercent(count, max),
    }));
  };

  const getReleaseDecadeLabel = (element: CollectionElement) => {
    const year = Number(element.sellday?.slice(0, 4));
    if (!Number.isFinite(year) || year <= 0) {
      return "発売年不明";
    }
    return `${Math.floor(year / 10) * 10}年代`;
  };

  const loadDailyStats = async (elements: CollectionElement[]) => {
    const requestId = ++dailyStatsRequestId;

    if (elements.length === 0) {
      dailyPlayTimes = [];
      totalPlayTimes = [];
      isDailyStatsLoading = false;
      hasDailyStatsError = false;
      return;
    }

    isDailyStatsLoading = true;
    hasDailyStatsError = false;
    try {
      const results = await commandGetAllCollectionElementDailyPlayTimes();
      if (requestId !== dailyStatsRequestId) return;

      dailyPlayTimes = results;
      totalPlayTimes = mergeDailyPlayTimes(dailyPlayTimes);
    } catch (e) {
      if (requestId !== dailyStatsRequestId) return;
      console.error("Failed to load library stats:", e);
      dailyPlayTimes = [];
      totalPlayTimes = [];
      hasDailyStatsError = true;
    } finally {
      if (requestId === dailyStatsRequestId) {
        isDailyStatsLoading = false;
      }
    }
  };

  const unsubscribeCollection = sidebarCollectionElements.subscribe((elements) => {
    void loadDailyStats(elements);
  });

  onMount(() => {
    backgroundState.set({
      imageUrl: null,
      opacity: 0,
    });

    void sidebarCollectionElements.load().catch((error) => {
      reportError("stats.collection.load", error);
    });

    return manageAsyncCleanup(
      listen<number>("collection-element-updated", () => {
        void sidebarCollectionElements.refetch().catch((error) => {
          reportError("stats.collection.refetch", error);
        });
      }),
      (error) => reportError("stats.collection.listen", error),
    );
  });

  const retryCollection = () => {
    void sidebarCollectionElements.load().catch((error) => {
      reportError("stats.collection.retry", error);
    });
  };

  onDestroy(() => {
    dailyStatsRequestId += 1;
    unsubscribeCollection();
  });

  $: elements = $sidebarCollectionElements;
  $: isInitialLoading = elements.length === 0 && $loading;
  $: waitingForHistory = isInitialLoading || isDailyStatsLoading;
  $: totalGames = elements.length;
  $: totalPlaySeconds = elements.reduce(
    (total, element) => total + Math.max(0, element.totalPlayTimeSeconds ?? 0),
    0,
  );
  $: playedGames = elements.filter((element) => element.totalPlayTimeSeconds > 0);
  $: favoriteCount = elements.filter((element) => element.likeAt).length;
  $: brandCount = new Set(
    elements.map((element) => element.brandname).filter(Boolean),
  ).size;
  $: statusCounts = countStatuses(elements);
  $: clearCount = statusCounts.get(PlayStatus.Cleared) ?? 0;
  $: clearRate = createPercent(clearCount, totalGames);
  $: ({ thisMonthSeconds, thisYearSeconds, weekdayStats } = summarizeDailyTimes(totalPlayTimes));
  $: heatmapSummary = buildPlayHeatmap(totalPlayTimes, now);
  $: streakStats = calculateStreakStats(totalPlayTimes);
  $: topPlayedGames = [...playedGames]
    .sort((a, b) => b.totalPlayTimeSeconds - a.totalPlayTimeSeconds)
    .slice(0, 6);
  $: latestPlayed = standard ? undefined : lastPlayed(elements);
  $: analysisElements = !standard || $showLibraryAnalysis ? elements : [];
  $: registrations = analysisElements.map(game => ({ game, date: parseDateTime(game.registeredAt) }));
  $: recentlyRegistered = [...registrations]
    .sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0))
    .slice(0, 5).map(({ game }) => game);
  $: statusStats = statuses.map(({ status, barClass, softClass }) => {
    const count = statusCounts.get(status) ?? 0;
    return {
      status,
      label: playStatusLabel[status],
      icon: playStatusIcon[status],
      count,
      percent: createPercent(count, totalGames),
      barClass,
      softClass,
    };
  });
  $: activeWeekday = [...weekdayStats].sort((a, b) => b.value - a.value)[0];
  $: registeredYearStats = buildBucketStats(
    registrations.map(({ date }) => date ? `${date.getFullYear()}年` : "登録年不明"),
  );
  $: releaseDecadeStats = buildBucketStats(analysisElements.map(getReleaseDecadeLabel));
  $: dailyPlaceholder = isDailyStatsLoading ? "読み込み中…" : hasDailyStatsError ? "日別記録を取得できません" : "";
  $: overviewCards = [
    {
      label: "登録",
      value: `${totalGames}本`,
      caption: `${playedGames.length}本プレイ済み`,
    },
    {
      label: "総プレイ",
      value: formatPlayTime(totalPlaySeconds),
      caption: dailyPlaceholder ? "" : `今年 ${formatPlayTime(thisYearSeconds)}`,
    },
    {
      label: "今月",
      value: dailyPlaceholder ? "—" : formatPlayTime(thisMonthSeconds),
      caption: dailyPlaceholder || `過去1年 ${heatmapSummary.activeDays}日`,
    },
    {
      label: "最長連続",
      value: dailyPlaceholder ? "—" : `${streakStats.longest}日`,
      caption: dailyPlaceholder ? "" : `直近 ${streakStats.recent}日 / ${formatDateLabel(streakStats.latestDate)}`,
    },
    {
      label: "クリア率",
      value: `${clearRate}%`,
      caption: `${clearCount}/${totalGames}本`,
    },
    {
      label: "お気に入り",
      value: `${favoriteCount}本`,
      caption: `${brandCount}ブランド`,
    },
  ] satisfies OverviewCard[];
</script>

<div bind:this={statsRoot} class="stats-page h-full overflow-y-auto text-text-primary" class:folio-records={journal} class:library-stats={standard}>
  {#if journal}
    <PlayJournal {elements} rows={dailyPlayTimes} busy={isDailyStatsLoading || isInitialLoading} error={$collectionError ?? (hasDailyStatsError ? "日別の記録を読み込めませんでした。" : "")} on:retry={() => $collectionError ? retryCollection() : void loadDailyStats(elements)} />
  {/if}
  <details class="stats-analysis" open={!journal}>
    <summary hidden={!journal}>ライブラリ全体の傾向</summary>
  <div class="stats-shell mx-auto max-w-[1440px] space-y-7 p-4 md:p-6 lg:p-8">
    <header class="flex flex-wrap items-end justify-between gap-5">
      <h1 class="text-2xl font-bold text-text-primary">プレイ記録</h1>
      {#if standard && (totalGames || isInitialLoading)}
        <div class="report-switch" role="group" aria-label="表示する記録">
          <button type="button" disabled={isInitialLoading} aria-pressed={!$showLibraryAnalysis} on:click={() => showLibraryAnalysis.set(false)}>プレイ履歴</button>
          <button type="button" disabled={isInitialLoading} aria-pressed={$showLibraryAnalysis} on:click={() => showLibraryAnalysis.set(true)}>ライブラリ分析</button>
        </div>
      {:else if latestPlayed}
        <button
          type="button"
          title={latestPlayed.gamename}
          aria-label={`最終プレイ: ${latestPlayed.gamename}`}
          class="stats-panel stats-panel--interactive group flex min-w-0 max-w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left"
          on:click={() =>
            latestPlayed && push(workPath(latestPlayed.id, latestPlayed.gamename))}
        >
          <div class="h-13 w-18 shrink-0 overflow-hidden rounded-md">
            <GameArtwork game={latestPlayed} />
          </div>
          <div class="min-w-0">
            <div class="text-[11px] font-semibold tracking-[0.06em] text-accent-primary">
              最近の記録
            </div>
            <div class="truncate text-sm font-semibold text-text-primary">
              {latestPlayed.gamename}
            </div>
            <div class="text-caption text-text-tertiary">
              最終プレイ {formatLastPlayed(latestPlayed.lastPlayAt)}
            </div>
          </div>
          <div class="i-material-symbols-chevron-right-rounded ml-1 h-4 w-4 shrink-0 text-text-tertiary transition-transform group-hover:translate-x-0.5" />
        </button>
      {/if}
    </header>

    {#if sectioned && totalGames > 0}
      <nav class="session-stats-navigation" aria-label="プレイ記録の項目">
        <button on:click={() => revealSection("stats-summary")}>記録の概要</button>
        <button on:click={() => revealSection("stats-activity")}>日別の記録</button>
        <button on:click={() => revealSection("stats-patterns")}>プレイの傾向</button>
        <button on:click={() => revealSection("stats-library")}>作品別の記録</button>
      </nav>
    {/if}
    <div class="stats-body space-y-7" aria-busy={waitingForHistory}>

    {#if isInitialLoading && !standard}
      <div class="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
        {#each Array(6) as _}
          <div class="stats-panel rounded-xl p-4">
            <Skeleton width="36px" height="36px" className="mb-3" />
            <Skeleton width="42%" height="1.5rem" />
            <Skeleton width="70%" height="0.85rem" className="mt-2" />
          </div>
        {/each}
      </div>
    {:else if !isInitialLoading && $collectionError && totalGames === 0}
      <div class="stats-notice stats-notice--error rounded-xl p-8 text-center" role="alert">
        <div class="i-material-symbols-error-outline-rounded mx-auto mb-3 h-10 w-10 text-accent-error" />
        <div class="text-h3 font-bold">統計データを読み込めませんでした</div>
        <div class="mt-2 text-body2 text-accent-error">{$collectionError}</div>
        <button
          type="button"
          class="mt-4 rounded bg-accent-accent px-4 py-2 text-body2 font-medium text-white hover:bg-accent-accent/80 disabled:cursor-not-allowed disabled:opacity-50"
          on:click={retryCollection}
          disabled={$loading}
        >
          {$loading ? "読み込み中…" : "再読み込み"}
        </button>
      </div>
    {:else if !isInitialLoading && totalGames === 0}
      <div class="stats-panel rounded-xl p-8 text-center">
        <div class="mx-auto mb-3 h-10 w-10 rounded-lg bg-accent-primary/12 p-2 text-accent-primary">
          <div class="i-material-symbols-bar-chart-rounded h-6 w-6" />
        </div>
        <div class="text-h3 font-bold">統計はまだありません</div>
        <div class="mt-2 text-body2 text-text-tertiary">
          ゲームを登録してプレイすると、ここにライブラリ全体の記録が集まります。
        </div>
      </div>
    {:else}
      {#if $collectionError && !isInitialLoading}
        <div class="stats-notice stats-notice--error mb-4 flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-body2 text-accent-error" role="alert">
          <span>{$collectionError}</span>
          <button
            type="button"
            class="shrink-0 rounded border border-accent-error/50 px-3 py-1 text-body3 hover:bg-accent-error/10 disabled:opacity-50"
            on:click={retryCollection}
            disabled={$loading}
          >
            再読み込み
          </button>
        </div>
      {/if}
      <section id="stats-summary" tabindex="-1"
        class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6"
        aria-label="主要指標"
      >
        <dl class:session-stats-summary={sectioned} class:totals={!sectioned}>
          {#each overviewCards as card (card.label)}
            <div>
              <dt>{card.label}</dt>
              {#if isInitialLoading}
                <dd><Skeleton width="56%" height="1.3em" /></dd>
                <div class="py-1"><Skeleton width="76%" height="10px" /></div>
              {:else}
                <dd>{card.value}</dd><p>{card.caption}</p>
              {/if}
            </div>
          {/each}
        </dl>
      </section>

      {#if !standard || !$showLibraryAnalysis || hasDailyStatsError}
      <section id="stats-activity" tabindex="-1" aria-label="日別の記録">
      {#if standard && waitingForHistory}
        <div role="status" aria-label="プレイ記録を読み込み中" class="play-heatmap history-heatmap">
          <div class="flex flex-wrap justify-between gap-4">
            <div class="flex items-center gap-3 min-h-8">
              <h3>プレイカレンダー</h3>
              <Skeleton width="76px" height="30px" />
            </div>
            <div class="flex flex-wrap items-center gap-2">
              {#each ["記録日", "最新記録", "年合計"] as label}
                <div class="stat-card">
                  <div>
                    <div class="stat-card-label self-center leading-none">{label}</div>
                    <div class="stat-card-value"><Skeleton width="min(14cqw, 56px)" height="18px" /></div>
                  </div>
                </div>
              {/each}
            </div>
          </div>
          <div class="heatmap-container border border-border-primary">
            <div class="heatmap-scroll-area overflow-x-auto custom-scrollbar" inert>
              <div class="heatmap-shell" style:--heatmap-weeks={heatmapSummary.weekCount}>
                <div class="pending-calendar">
                  {#each weekdayLabels as day}<span>{day}</span>{/each}
                </div>
              </div>
            </div>
            <div class="heatmap-footer flex flex-wrap items-center justify-between gap-3">
              <Skeleton width="min(314px, 100%)" height="19px" />
              <Skeleton width="108px" height="16px" />
            </div>
          </div>
        </div>
      {:else if isDailyStatsLoading}
        <section class="stats-panel rounded-xl p-5 md:p-6">
          <div class="mb-4 flex items-center gap-3">
            <Skeleton width="32px" height="32px" />
            <div class="flex-1">
              <Skeleton width="180px" height="1.4rem" />
              <Skeleton width="120px" height="0.8rem" className="mt-2" />
            </div>
          </div>
          <Skeleton width="100%" height="9rem" />
        </section>
      {:else if !standard}
        <PlayHeatmap
          isTotalHeatmap={true}
          {totalPlayTimes}
          dailyDataUnavailable={hasDailyStatsError}
          baseColor={totalHeatmapColor}
          journal={journal}
        />
      {/if}

      {#if hasDailyStatsError}
        <div class="stats-notice stats-notice--warning flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-body2 text-text-secondary" role="alert">
          <span>日別の記録を読み込めませんでした。総プレイ時間とプレイ状態は引き続き確認できます。</span>
          <button type="button" class="rounded border border-border-primary px-3 py-1 hover:bg-bg-tertiary"
            on:click={() => void loadDailyStats(elements)}>日別の記録を再読み込み</button>
        </div>
      {/if}
      {#if standard && !$showLibraryAnalysis && !waitingForHistory}
        <PlayHistory {elements} rows={dailyPlayTimes} totals={totalPlayTimes} topPlayed={topPlayedGames} unavailable={hasDailyStatsError} />
      {/if}
      </section>
      {/if}
      {#if standard && (isInitialLoading || (!$showLibraryAnalysis && isDailyStatsLoading))}
        <div class="pending-records" class:analysis={$showLibraryAnalysis} aria-hidden="true">
          {#each $showLibraryAnalysis ? ["プレイ状態", "曜日別のプレイ時間"] : ["プレイ履歴", "よく遊んだゲーム"] as label, index}
            <div>
              <h2>{label}</h2>
              {#each Array(4) as _}
                <div class="flex items-center gap-3 py-2">
                  {#if !$showLibraryAnalysis}
                    <Skeleton width={index ? "40px" : "76px"} height={index ? "40px" : "50px"} />
                  {/if}
                  <div class="flex-1"><Skeleton width="65%" height="13px" /></div>
                  <Skeleton width="48px" height="12px" />
                </div>
              {/each}
            </div>
          {/each}
        </div>
      {:else if !standard || $showLibraryAnalysis}
      <section id="stats-patterns" tabindex="-1" class="grid gap-4 xl:grid-cols-[1fr_1fr]">
        <div class="stats-panel rounded-xl p-5 md:p-6">
          <div class="mb-5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <h2 class="text-h3 font-bold tracking-tight">プレイ状態</h2>
                <div class="mt-1 text-caption text-text-tertiary">
                {clearCount}本クリア / {totalGames}本中
              </div>
            </div>
            <div class="i-material-symbols-checklist h-6 w-6 text-accent-primary" />
          </div>
          {#if standard}
            <div class="status-bar" aria-hidden="true">
              {#each statusStats as stat}
                {#if stat.count}<span class={stat.barClass} style:flex-grow={stat.count}></span>{/if}
              {/each}
            </div>
          {/if}
          <div class="space-y-4">
            {#each statusStats as stat (stat.status)}
              <div class="stats-status-row rounded-lg px-2 py-2 transition-colors hover:bg-bg-primary/45">
                <div class="mb-1.5 flex items-center gap-2">
                  <div class="stats-status-icon flex h-7 w-7 items-center justify-center rounded-md {stat.softClass}">
                    <div class="{stat.icon} h-4 w-4" />
                  </div>
                  <div class="min-w-0 flex-1 text-sm font-semibold">
                    {stat.label}
                  </div>
                  <div class="text-sm text-text-secondary">
                    {stat.count}本
                  </div>
                  <div class="w-10 text-right text-caption text-text-tertiary">
                    {stat.percent}%
                  </div>
                </div>
                <div class="stats-measure h-2 overflow-hidden rounded-full border border-border-primary/50 bg-bg-primary">
                  <div
                    class="h-full rounded-full {stat.barClass}"
                    style="width: {stat.percent}%;"
                  />
                </div>
              </div>
            {/each}
          </div>
        </div>

        <div class="stats-panel rounded-xl p-5 md:p-6">
          <div class="mb-5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <h2 class="text-h3 font-bold tracking-tight">{standard ? "曜日別のプレイ時間" : "曜日リズム"}</h2>
                <div class="mt-1 text-caption text-text-tertiary">
                {dailyPlaceholder || (activeWeekday?.value ? `最も長く遊んだ曜日は${activeWeekday.label}曜日` : "記録なし")}
              </div>
            </div>
            <div class="i-material-symbols-calendar-month-outline-rounded h-6 w-6 text-accent-primary" />
          </div>
          <div class="space-y-3">
            {#each weekdayStats as stat (stat.label)}
              <div class="stats-rhythm-row grid grid-cols-[2rem_minmax(0,1fr)_5rem] items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-bg-primary/45">
                <div class="text-sm font-semibold text-text-secondary">
                  {stat.label}
                </div>
                <div class="stats-measure h-2.5 overflow-hidden rounded-full bg-bg-primary">
                  <div
                    class="weekday-bar h-full rounded-full bg-accent-primary"
                    class:muted={activeWeekday?.label !== stat.label && stat.value > 0}
                    style="width: {stat.percent}%;"
                  />
                </div>
                <div class="text-right text-caption text-text-tertiary">
                  {dailyPlaceholder ? "—" : stat.valueText}
                </div>
              </div>
            {/each}
          </div>
        </div>
      </section>

      <section id="stats-library" tabindex="-1" class="grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
        {#if !standard}
        <div class="stats-panel rounded-xl p-5 md:p-6">
          <div class="mb-5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <h2 class="text-h3 font-bold tracking-tight">よく遊んだゲーム</h2>
                <div class="mt-1 text-caption text-text-tertiary">
                累計プレイ時間順
              </div>
            </div>
            <div class="i-material-symbols-whatshot-rounded h-6 w-6 text-accent-warning" />
          </div>
          {#if topPlayedGames.length === 0}
            <div class="rounded-md bg-bg-primary p-4 text-body2 text-text-tertiary">
              プレイ時間のあるゲームはまだありません。
            </div>
          {:else}
            <div class="space-y-2">
              {#each topPlayedGames as game, index (game.id)}
                <button
                  type="button"
                  title={game.gamename}
                  class="stats-game-row stats-panel--interactive group grid w-full grid-cols-[1.5rem_2.75rem_minmax(0,1fr)_auto] items-center gap-3 rounded-lg bg-bg-primary/60 p-2.5 text-left transition-colors sm:grid-cols-[2rem_3.25rem_minmax(0,1fr)_auto]"
                  on:click={() => push(workPath(game.id, game.gamename))}
                >
                  <div class="text-center text-sm font-bold text-text-tertiary">
                    {index + 1}
                  </div>
                  <div class="stats-game-art h-11 w-11 overflow-hidden rounded-lg bg-bg-tertiary ring-1 ring-white/5 sm:h-12 sm:w-12">
                    <img
                      src={game.thumbnail
                        ? `${convertFileSrc(game.thumbnail)}?v=${game.updatedAt}`
                        : "/images/dummy_thumbnail.svg"}
                      alt=""
                      class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      loading="lazy"
                      on:error={(e) => {
                        const image = e.currentTarget;
                        if (image instanceof HTMLImageElement) {
                          image.src = "/images/dummy_thumbnail.svg";
                        }
                      }}
                    />
                  </div>
                  <div class="min-w-0">
                    <div class="truncate text-sm font-semibold text-text-primary">
                      {game.gamename}
                    </div>
                    <div class="truncate text-caption text-text-tertiary">
                      {game.brandname || "ブランド不明"}
                    </div>
                  </div>
                  <div class="text-right">
                    <div class="whitespace-nowrap text-sm font-semibold text-text-primary">
                      {formatPlayTime(game.totalPlayTimeSeconds)}
                    </div>
                    <div class="text-caption text-text-tertiary">
                      {formatLastPlayed(game.lastPlayAt)}
                    </div>
                  </div>
                </button>
              {/each}
            </div>
          {/if}
        </div>

        {/if}
        <div class="year-groups space-y-4">
          <div class="stats-panel rounded-xl p-5 md:p-6">
            <div class="mb-5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <h2 class="text-h3 font-bold tracking-tight">登録した年</h2>
                <div class="mt-1 text-caption text-text-tertiary">
                  最近の追加ペース
                </div>
              </div>
              <div class="i-material-symbols-library-add-check-outline-rounded h-6 w-6 text-accent-primary" />
            </div>
            {#if registeredYearStats.length === 0}
              <div class="rounded-lg bg-bg-primary/50 px-3 py-2 text-body2 text-text-tertiary">
                登録日の記録はまだありません。
              </div>
            {:else}
              <div class="space-y-2">
                {#each registeredYearStats as stat (stat.label)}
                  <div class="stats-bucket-row grid grid-cols-[5rem_minmax(0,1fr)_3.5rem] items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-bg-primary/45">
                    <div class="truncate text-caption text-text-tertiary">
                      {stat.label}
                    </div>
                    <div class="stats-measure h-2 overflow-hidden rounded-full border border-border-primary/50 bg-bg-primary">
                      <div
                        class="h-full rounded-full bg-accent-success"
                        style="width: {stat.percent}%;"
                      />
                    </div>
                    <div class="text-right text-caption text-text-secondary">
                      {stat.valueText}
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </div>

          <div class="stats-panel rounded-xl p-5 md:p-6">
            <div class="mb-5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <h2 class="text-h3 font-bold tracking-tight">発売年代</h2>
                <div class="mt-1 text-caption text-text-tertiary">
                  ライブラリの世代感
                </div>
              </div>
              <div class="i-material-symbols-auto-stories-outline-rounded h-6 w-6 text-accent-warning" />
            </div>
            {#if releaseDecadeStats.length === 0}
              <div class="rounded-lg bg-bg-primary/50 px-3 py-2 text-body2 text-text-tertiary">
                発売年の記録はまだありません。
              </div>
            {:else}
              <div class="space-y-2">
                {#each releaseDecadeStats as stat (stat.label)}
                  <div class="stats-bucket-row grid grid-cols-[5rem_minmax(0,1fr)_3.5rem] items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-bg-primary/45">
                    <div class="truncate text-caption text-text-tertiary">
                      {stat.label}
                    </div>
                    <div class="stats-measure h-2 overflow-hidden rounded-full border border-border-primary/50 bg-bg-primary">
                      <div
                        class="h-full rounded-full bg-accent-warning"
                        style="width: {stat.percent}%;"
                      />
                    </div>
                    <div class="text-right text-caption text-text-secondary">
                      {stat.valueText}
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      </section>

      {#if recentlyRegistered.length > 0}
        <section class="stats-panel rounded-xl p-5 md:p-6">
          <div class="mb-4 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <h2 class="text-h3 font-bold tracking-tight">最近ライブラリに入ったゲーム</h2>
              <div class="mt-1 text-caption text-text-tertiary">
                登録日の新しい順
              </div>
            </div>
            <div class="i-material-symbols-storefront-outline h-6 w-6 text-accent-primary" />
          </div>
          <div class="added-games grid gap-2 md:grid-cols-2 xl:grid-cols-5">
            {#each recentlyRegistered as game (game.id)}
              <button
                type="button"
                title={game.gamename}
                class="stats-added-row stats-panel--interactive group flex min-w-0 items-center justify-between gap-3 rounded-lg bg-bg-primary/60 px-3 py-2.5 text-left"
                  on:click={() => push(workPath(game.id, game.gamename))}
              >
                {#if standard}<div class="added-cover"><GameArtwork {game} /></div>{/if}
                <div class="min-w-0">
                  <div class="truncate text-sm font-semibold text-text-primary">
                    {game.gamename}
                  </div>
                  <div class="mt-1 text-caption text-text-tertiary">
                    {parseDateTime(game.registeredAt)?.toLocaleDateString("ja-JP") ??
                      "登録日不明"}
                  </div>
                </div>
                <div class="i-material-symbols-chevron-right-rounded h-4 w-4 shrink-0 text-text-tertiary transition-transform group-hover:translate-x-0.5" />
              </button>
            {/each}
          </div>
        </section>
      {/if}
      {/if}
    {/if}
    </div>
  </div>
  </details>
</div>

<style>
  .pending-calendar {
    --step: calc(var(--heatmap-cell) + var(--heatmap-gap));
    display: grid;
    grid-template-rows: repeat(7, var(--heatmap-cell));
    row-gap: var(--heatmap-gap);
    margin: calc(1.2rem + 8px) 0 0 2rem;
    background-color: var(--skeleton-fill, rgb(var(--color-bg-tertiary)));
    background-image: linear-gradient(90deg, transparent var(--heatmap-cell), rgb(var(--color-bg-secondary)) 0),
      linear-gradient(transparent var(--heatmap-cell), rgb(var(--color-bg-secondary)) 0);
    background-size: var(--step) var(--step);
  }
  .pending-calendar span { margin-left: -1.25rem; color: rgb(var(--color-text-tertiary)); font-size: 11px; line-height: var(--heatmap-cell); }
  .pending-records { display: grid; grid-template-columns: 1.12fr 1fr; gap: clamp(28px, 4vw, 72px); }
  .pending-records h2 { font-size: 17px; font-weight: 650; margin-bottom: 14px; }
  @media (max-width: 1050px) { .pending-records:not(.analysis) { grid-template-columns: 1fr; } }
  .status-bar { display: flex; gap: 3px; height: 12px; border-radius: 4px; overflow: hidden; margin: 0 0 16px; }
  .added-cover { width: 100%; aspect-ratio: 1.6; border-radius: 8px; overflow: hidden; margin-bottom: 10px; }
  .stats-page { font-variant-numeric: tabular-nums; }
  .stats-page.folio-records{background:rgb(var(--color-bg-primary))}
  .folio-records .stats-shell{min-height:0}
  .folio-records .session-stats-navigation{display:flex;flex-wrap:wrap;gap:8px;padding-bottom:20px;border-bottom:1px solid var(--color-border-primary)}
  .folio-records .session-stats-navigation button{padding:9px 14px;border:1px solid var(--color-border-primary);border-radius:3px;font-size:12px;color:rgb(var(--color-text-secondary));background:rgb(var(--color-bg-secondary))}
  .folio-records .session-stats-navigation button:hover{border-color:rgb(var(--folio-record-ink));color:rgb(var(--folio-record-ink))}
  .folio-records .session-stats-summary>div{padding:12px 18px;border-left:2px solid var(--color-border-primary)}
  .folio-records .session-stats-summary p{font-size:11px;color:rgb(var(--color-text-tertiary));margin-top:6px}
  .folio-records .stats-panel{border-radius:3px;border:1px solid var(--color-border-primary);padding:24px;background:rgb(var(--color-bg-secondary));box-shadow:none}
  .folio-records .stats-panel--interactive:hover{transform:none;box-shadow:none}
  .folio-records .stats-panel h2{font-size:16px;font-weight:500;letter-spacing:-.02em}
  .folio-records .stats-panel :global(h2+div){font-size:11px;margin-top:7px}
  .folio-records .stats-status-row{border-radius:0;padding:10px 0;border-top:1px solid var(--color-border-primary)}
  .folio-records .stats-status-icon{border-radius:2px;background:transparent;color:rgb(var(--folio-record-ink))}
  .folio-records .stats-measure{height:5px;border:0;border-radius:1px;background:rgb(var(--color-bg-tertiary))}
  .folio-records .stats-measure>div{border-radius:1px;background:rgb(var(--folio-record-ink));opacity:.8}
  .folio-records .stats-rhythm-row,.folio-records .stats-bucket-row{border-radius:0;padding:8px 0;font-variant-numeric:tabular-nums}
  .folio-records .stats-game-row{grid-template-columns:24px 80px minmax(0,1fr) auto;border:0;border-top:1px solid var(--color-border-primary);border-radius:0;background:transparent;padding:14px 0;gap:14px}
  .folio-records .stats-game-art{height:56px;width:80px;border-radius:2px;box-shadow:none}
  .folio-records .stats-game-art img{object-fit:contain;transform:none}
  .folio-records .stats-game-row:hover,.folio-records .stats-added-row:hover{background:rgba(var(--folio-record-ink),.05)}
  .folio-records .stats-added-row{border-radius:0;border:0;border-top:1px solid var(--color-border-primary);padding:14px 8px;background:transparent}
  @media(max-width:700px){.folio-records .stats-panel{padding:18px}.folio-records .stats-game-row{grid-template-columns:20px 60px minmax(0,1fr) auto;gap:8px}.folio-records .stats-game-art{width:60px;height:48px}.folio-records .session-stats-summary>div{padding:10px}}
  .totals {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    row-gap: 20px;
    padding: 22px 0;
    border-block: 1px solid var(--color-border-primary);
  }
  .totals > div { padding-inline: clamp(10px, 1.3vw, 22px); }
  .totals > div + div { border-left: 1px solid var(--color-border-primary); }
  .totals dt { color: rgb(var(--color-text-secondary)); font-size: 13px; }
  .totals dd { font-size: clamp(18px, 1.55vw, 26px); font-weight: 650; margin: 6px 0 3px; line-height: 1.3; overflow-wrap: anywhere; }
  .totals p { color: rgb(var(--color-text-tertiary)); font-size: 12px; }
  @media (max-width: 1220px) {
    .totals { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .totals > div:nth-child(3n+1) { border-left: 0; }
  }
  @media (max-width: 580px) {
    .totals { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .totals > div:nth-child(n) { border: 0; }
  }
  .stats-page:not(.library-stats) {
    background:
      radial-gradient(
        circle at 12% 0%,
        rgba(var(--color-accent-primary), 0.08),
        transparent 28rem
      ),
      linear-gradient(
        180deg,
        rgba(var(--color-bg-primary), 0.98) 0%,
        rgb(var(--color-bg-primary)) 55%
      );
  }

  .stats-page.library-stats { background: rgb(var(--color-bg-primary)); }

  .stats-shell {
    min-height: 100%;
  }

  .stats-panel {
    border: 1px solid rgba(var(--color-text-primary), 0.08);
    background: linear-gradient(
      145deg,
      rgba(var(--color-bg-secondary), 0.96),
      rgba(var(--color-bg-secondary), 0.82)
    );
    box-shadow:
      inset 0 1px 0 rgba(var(--color-text-primary), 0.04),
      0 12px 30px rgba(0, 0, 0, 0.08);
  }

  .stats-panel--interactive {
    border: 1px solid rgba(var(--color-text-primary), 0.08);
    transition:
      transform 180ms ease,
      border-color 180ms ease,
      background-color 180ms ease,
      box-shadow 180ms ease;
  }

  .stats-panel--interactive:hover {
    border-color: rgba(var(--color-accent-primary), 0.38);
    box-shadow:
      inset 0 1px 0 rgba(var(--color-text-primary), 0.05),
      0 10px 24px rgba(var(--color-accent-primary), 0.1);
    transform: translateY(-1px);
  }

  .stats-panel--interactive:active {
    transform: translateY(0);
  }

  .stats-notice {
    border: 1px solid rgba(var(--color-text-primary), 0.08);
  }

  .stats-notice--error {
    border-color: rgba(var(--color-accent-error), 0.5);
    background: rgba(var(--color-accent-error), 0.1);
  }

  .stats-notice--warning {
    border-color: rgba(var(--color-accent-warning), 0.3);
    background: rgba(var(--color-accent-warning), 0.08);
  }

  .weekday-bar {
    transition: opacity 180ms ease, width 300ms ease;
  }

  .weekday-bar.muted {
    opacity: 0.48;
  }

  .stats-page button:focus-visible {
    outline: 2px solid rgb(var(--color-accent-primary)) !important;
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    .stats-page *,
    .stats-page *::before,
    .stats-page *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      scroll-behavior: auto !important;
      transition-duration: 0.01ms !important;
    }
  }
</style>
