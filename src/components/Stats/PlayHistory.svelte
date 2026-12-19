<script lang="ts">
  import { push } from "svelte-spa-router";
  import GameArtwork from "@/components/Home/GameArtwork.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import PlayHeatmap from "@/components/Work/PlayHeatmap.svelte";
  import { formatLocalDateKey, getPlayHeatmapYears, parseLocalDateKey } from "@/lib/playHeatmap";
  import { workPath } from "@/lib/routeHelper";
  import type { CollectionElement, CollectionElementDailyPlayTime } from "@/lib/types";
  import { formatRecordedTime } from "@/lib/utils";
  import { historyView } from "@/store/pageSession";
  import { playHistoryForYear } from "./playHistory";

  export let elements: CollectionElement[];
  export let rows: CollectionElementDailyPlayTime[];
  export let totals: CollectionElementDailyPlayTime[];
  export let unavailable = false;
  export let topPlayed: CollectionElement[];

  const now = new Date();
  const today = formatLocalDateKey(now);
  const years = getPlayHeatmapYears(totals, now);
  const latest = totals.findLast(row => row.playDate <= today && row.playTimeSeconds > 0);
  let year = years.includes($historyView.year) ? $historyView.year : Number(latest?.playDate.slice(0, 4)) || now.getFullYear();
  let selected = $historyView.day;
  let lifetime = $historyView.lifetime;
  $: if (!unavailable) historyView.set({ year, day: selected, lifetime });
  $: history = playHistoryForYear(elements, rows, year, today);
  $: index = Math.max(0, history.days.findIndex(day => day.key === selected));
  $: current = history.days[index];
  $: ranking = lifetime || unavailable
    ? topPlayed.map(element => ({ element, seconds: element.totalPlayTimeSeconds }))
    : history.ranking.slice(0, 6);
  const dateLabel = (key: string) => parseLocalDateKey(key)?.toLocaleDateString("ja-JP", {
    month: "long", day: "numeric", weekday: "short",
  });
  function pickDate(key: string) { selected = key; }
</script>

{#if !unavailable}
  <PlayHeatmap
    isTotalHeatmap
    totalPlayTimes={totals}
    baseColor={{ r: 113, g: 164, b: 255 }}
    bind:selectedYear={year}
    selectedDate={current?.key ?? ""}
    onPickDate={pickDate}
  />
{/if}

<div class="history-columns" class:unavailable>
  {#if !unavailable}
  <section class="sessions" aria-label="日別のプレイ履歴">
    <div class="heading">
      <h2>プレイ履歴</h2>
      {#if current}
        <div class="pager">
          <button type="button" aria-label="この年の最新の記録" disabled={!index} on:click={() => pickDate(history.days[0].key)}>最新</button>
          <button type="button" aria-label="前の記録日" title="前の記録日" disabled={index + 1 >= history.days.length}
            on:click={() => pickDate(history.days[index + 1].key)}><LibraryIcon name="previous" /></button>
          <button type="button" aria-label="次の記録日" title="次の記録日" disabled={!index}
            on:click={() => pickDate(history.days[index - 1].key)}><LibraryIcon name="next" /></button>
        </div>
      {/if}
    </div>
    <div aria-live="polite" aria-atomic="true" class="sr-only">{current ? dateLabel(current.key) + "の記録" : "記録なし"}</div>
    {#each history.days.slice(index, index + 3) as day (day.key)}
      <div class="session" class:current={day.key === current.key}>
        <div class="day">
          <time datetime={day.key}>{dateLabel(day.key)}</time>
          <span>{formatRecordedTime(day.games.reduce((sum, game) => sum + game.seconds, 0))}</span>
        </div>
        {#each day.games as game (game.element.id)}
          <button class="game" type="button" title={game.element.gamename} on:click={() => push(workPath(game.element.id, game.element.gamename))}>
            <span class="art"><GameArtwork game={game.element} /></span>
            <span class="info">
              <strong>{game.element.gamename}</strong>
              <span>{game.element.brandname}</span>
            </span>
            {#if day.games.length > 1}<span class="duration">{formatRecordedTime(game.seconds)}</span>{/if}
            <LibraryIcon name="next" size={16} />
          </button>
        {/each}
      </div>
    {:else}
      <p class="vacant">{year}年のプレイ履歴はありません</p>
    {/each}
  </section>

  {/if}
  <section class="ranking" aria-label="プレイ時間ランキング">
    <div class="heading">
      <h2>よく遊んだゲーム</h2>
      {#if !unavailable}
      <div class="switch" role="group" aria-label="プレイ時間の集計期間">
        <button type="button" aria-pressed={!lifetime} on:click={() => lifetime = false}>{year}年</button>
        <button type="button" aria-pressed={lifetime} on:click={() => lifetime = true}>累計</button>
      </div>
      {:else}
        <span class="duration">累計</span>
      {/if}
    </div>
    {#each ranking as game, position (game.element.id)}
      <button type="button" class="game" title={game.element.gamename} on:click={() => push(workPath(game.element.id, game.element.gamename))}>
        <span class="place">{position + 1}</span>
        <span class="art"><GameArtwork game={game.element} /></span>
        <span class="info">
          <strong>{game.element.gamename}</strong>
          <span class="track"><span style:width={100 * game.seconds / ranking[0].seconds + "%"}></span></span>
        </span>
        <span class="duration">{formatRecordedTime(game.seconds)}</span>
      </button>
    {:else}
      <p class="vacant">プレイ時間の記録がありません</p>
    {/each}
  </section>
</div>

<style>
  .history-columns { display: grid; grid-template-columns: var(--history-columns, minmax(0, 1.12fr) minmax(0, 1fr)); gap: var(--report-gap); }
  .history-columns.unavailable { display: block; margin-top: 24px; }
  section {
    min-width: 0;
    border-radius: 10px;
    background: var(--detail-surface);
    border: 1px solid var(--detail-edge);
    padding: 16px var(--report-gap);
  }
  .heading, .day, .game, .switch, .pager, button { display: flex; align-items: center; }
  .heading, .day { justify-content: space-between; gap: 8px; }
  .heading { flex-wrap: wrap; min-height: 36px; margin-bottom: 14px; }
  h2 { font-size: 17px; font-weight: 650; }
  button { background: none; color: rgb(var(--color-text-secondary)); font-size: 13px; justify-content: center; border-radius: 7px; }
  button:enabled:hover { background: rgb(var(--color-bg-tertiary)); color: rgb(var(--color-text-primary)); }
  button:focus-visible { outline: 2px solid rgb(var(--color-text-link)); outline-offset: 1px; }
  button:disabled { opacity: .45; }
  .pager { gap: 4px; }
  .pager button { height: 32px; min-width: 32px; border: 1px solid var(--color-border-primary); }
  .pager button:first-child { padding-inline: 10px; font-weight: 550; }
  .switch { background: rgb(var(--color-bg-tertiary)); border-radius: 8px; padding: 3px; gap: 2px; }
  .switch button { height: 28px; padding-inline: 10px; border-radius: 5px; }
  .switch button[aria-pressed=true] { font-weight: 600; color: var(--highlight); background: rgb(var(--color-bg-secondary)); box-shadow: 0 1px 3px rgb(0 0 0 / 8%); }
  .session + .session { margin-top: 14px; }
  .day { color: rgb(var(--color-text-secondary)); font-size: 13px; font-weight: 550; padding: 0 0 8px; border-bottom: 1px solid var(--color-border-primary); }
  .session.current time { color: var(--highlight); }
  .day span, .place, .vacant { color: rgb(var(--color-text-tertiary)); }
  .game { text-align: left; width: 100%; padding: 9px 0; gap: 12px; }
  .game:enabled:hover { box-shadow: 6px 0 rgb(var(--color-bg-tertiary)), -6px 0 rgb(var(--color-bg-tertiary)); }
  .game:hover strong { color: var(--highlight); }
  .art { width: 76px; height: 50px; flex: none; border-radius: 7px; overflow: hidden; }
  .info { flex: 1; min-width: 0; }
  .info > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  strong { color: rgb(var(--color-text-primary)); font-size: 14px; font-weight: 600; }
  .info > span { margin-top: 5px; font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .duration { font-weight: 550; flex: none; }
  .place { flex: none; width: 1.2em; text-align: center; font-weight: 600; }
  .ranking .art { width: 40px; height: 40px; }
  .info .track { margin-top: 9px; background: rgb(var(--color-bg-tertiary)); height: 4px; border-radius: 2px; }
  .track span { display: block; height: 100%; background: rgb(var(--color-accent-primary)); border-radius: inherit; min-width: 2px; }
  .vacant { padding: 28px 4px; font-size: 14px; }
  @media (max-width: 1050px) {
    .game { gap: 9px; }
    .art { width: 60px; height: 44px; }
  }
</style>
