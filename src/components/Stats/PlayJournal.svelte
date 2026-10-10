<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { link } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import type { CollectionElement, CollectionElementDailyPlayTime } from "@/lib/types";
  import { formatLocalDateKey } from "@/lib/playHeatmap";
  import { formatPlayTime } from "@/lib/utils";
  import { workPath } from "@/lib/routeHelper";
  import { buildJournalMonth, latestJournalDate } from "./playJournal";
  export let elements: CollectionElement[] = [];
  export let rows: CollectionElementDailyPlayTime[] = [];
  export let busy = false;
  export let error = "";
  const dispatch = createEventDispatcher<{retry:void}>();
  const today = new Date();
  const todayKey = formatLocalDateKey(today);
  const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
  let month = new Date(today.getFullYear(), today.getMonth(), 1);
  let selectedKey = todayKey;
  let initialized = false;
  $: latest = latestJournalDate(elements, rows);
  $: if (!initialized && !busy && latest) {
    month = new Date(latest.getFullYear(), latest.getMonth(), 1);
    selectedKey = formatLocalDateKey(latest);
    initialized = true;
  }
  $: calendar = buildJournalMonth(elements, rows, month);
  $: selected = calendar.days.find(day => day.key === selectedKey) ?? calendar.days[0];
  $: monthLabel = month.toLocaleDateString("ja-JP", {year:"numeric", month:"long"});
  const image = (game:CollectionElement) => game.thumbnail ? `${convertFileSrc(game.thumbnail)}?v=${game.updatedAt}` : "/images/dummy_thumbnail.svg";
  const imageError = (event:Event) => { const target = event.currentTarget as HTMLImageElement; if (!target.src.endsWith("/images/dummy_thumbnail.svg")) target.src = "/images/dummy_thumbnail.svg"; };
  function changeMonth(offset:number) {
    initialized = true;
    month = new Date(month.getFullYear(), month.getMonth() + offset, 1);
    const next = buildJournalMonth(elements, rows, month);
    selectedKey = (next.days.filter(day => day.seconds > 0).at(-1) ?? next.days[0]).key;
  }
  function goToMonth(date:Date) {
    initialized = true;
    month = new Date(date.getFullYear(), date.getMonth(), 1);
    selectedKey = formatLocalDateKey(date);
  }
</script>

<section class="play-journal" aria-label="月ごとのプレイ記録" aria-busy={busy}>
  <header class="journal-heading"><div><h1>プレイ記録</h1><p>遊んだ日から、作品を辿る。</p></div><div class="journal-total"><span>{monthLabel}の記録</span><strong>{busy || error ? "—" : formatPlayTime(calendar.seconds)}</strong><small>{busy || error ? "読み込み状況を確認してください" : `${calendar.activeDays}日 · ${calendar.games.length}作品`}</small></div></header>
  {#if error}<div class="journal-notice" role="alert"><p>{error}</p><button disabled={busy} on:click={() => dispatch("retry")}>再読み込み</button></div>{/if}
  <div class="journal-monthbar">
    <div class="journal-month-switch"><button aria-label="前の月" on:click={() => changeMonth(-1)}><span class="i-material-symbols-chevron-left-rounded" /></button><h2 aria-live="polite">{monthLabel}</h2><button aria-label="次の月" on:click={() => changeMonth(1)}><span class="i-material-symbols-chevron-right-rounded" /></button></div>
    <div class="journal-date-tools"><button on:click={() => goToMonth(today)}>今月</button>{#if latest}<button on:click={() => goToMonth(latest)}>最後の記録へ</button>{/if}</div>
  </div>
  <div class="journal-desk">
    <div class="journal-calendar" role="group" aria-label={monthLabel + "のカレンダー"}>
      <div class="journal-weekdays">{#each weekdays as label}<span>{label}</span>{/each}</div>
      <div class="journal-days">
        {#each calendar.cells as day}
          {#if day}
            <button class="journal-day" class:has-record={day.seconds > 0 && !error} class:is-today={day.key === todayKey} aria-label={`${day.key} ${busy ? "読み込み中" : error ? "記録を取得できません" : day.seconds ? formatPlayTime(day.seconds) : "記録なし"}`} aria-pressed={selected?.key === day.key} on:click={() => { if (day) selectedKey = day.key; }}>
              <span class="journal-day-number">{day.date.getDate()}</span>
              {#if !busy && !error && day.seconds > 0}<strong>{formatPlayTime(day.seconds)}</strong><div class="journal-day-books">{#each day.games.slice(0,2) as game}<img src={image(game.element)} alt="" loading="lazy" on:error={imageError} />{/each}{#if day.games.length > 2}<span>+{day.games.length - 2}</span>{/if}</div>{/if}
            </button>
          {:else}<div class="journal-day journal-day--outside" aria-hidden="true" />{/if}
        {/each}
      </div>
    </div>
    <aside class="journal-day-detail" aria-live="polite" aria-label="選択した日の記録">
      <header><span>{selected.date.toLocaleDateString("ja-JP",{weekday:"long"})}</span><h2>{selected.date.toLocaleDateString("ja-JP",{month:"long",day:"numeric"})}</h2><p>{busy || error ? "—" : formatPlayTime(selected.seconds)}</p></header>
      {#if busy}<p class="journal-empty" role="status">プレイ記録を読み込んでいます…</p>
      {:else if error}<p class="journal-empty">記録を読み込むと、この日の作品が表示されます。</p>
      {:else if selected.games.length}
        <div class="journal-day-list">{#each selected.games as game}<a href={workPath(game.element.id,game.element.gamename)} use:link class="journal-game"><img src={image(game.element)} alt="" on:error={imageError} /><div><strong>{game.element.gamename}</strong><span>{game.element.brandname || "ブランド未登録"}</span><small>{formatPlayTime(game.seconds)}</small></div><span class="i-material-symbols-open-in-new-rounded" aria-hidden="true" /></a>{/each}</div>
      {:else}<div class="journal-empty"><span class="i-material-symbols-event-note-outline-rounded" aria-hidden="true" /><p>この日の記録はありません。</p><small>遊んだ日をカレンダーから選ぶと、作品ごとの時間を確認できます。</small></div>{/if}
    </aside>
  </div>
  <section class="journal-month-games" aria-label="この月に遊んだ作品"><header><h2>この月の作品</h2><span>{calendar.games.length}作品</span></header>
    {#if busy}<p class="journal-empty">読み込み中…</p>{:else if error}<p class="journal-empty">日別の記録が取得できると、作品別の時間が表示されます。</p>{:else if !calendar.games.length}<p class="journal-empty">この月のプレイ記録はありません。</p>{:else}<div class="journal-book-list">{#each calendar.games as game}<a href={workPath(game.element.id,game.element.gamename)} use:link><img src={image(game.element)} alt="" loading="lazy" on:error={imageError} /><div class="journal-book-copy"><strong>{game.element.gamename}</strong><span>{game.element.brandname}</span><div class="journal-time-line"><i style={`width:${Math.round(game.seconds / calendar.seconds * 100)}%`} /></div></div><span>{formatPlayTime(game.seconds)}</span></a>{/each}</div>{/if}
  </section>
</section>

<style>
  .play-journal{max-width:1440px;margin:auto;padding:32px 36px 36px;color:rgb(var(--color-text-primary))}
  .journal-heading{display:flex;justify-content:space-between;align-items:start;gap:24px;margin-bottom:32px}.journal-heading h1{font-size:28px;font-weight:600;letter-spacing:-.04em}.journal-heading p{font-size:13px;color:rgb(var(--color-text-tertiary));margin-top:8px}.journal-total{text-align:right;display:flex;flex-direction:column;gap:4px}.journal-total>span,.journal-total small{font-size:12px;color:rgb(var(--color-text-tertiary))}.journal-total strong{font-size:30px;font-weight:500;font-variant-numeric:tabular-nums;letter-spacing:-.03em}
  button{color:inherit;cursor:pointer;border:1px solid var(--color-border-primary);background:transparent;border-radius:6px;font:inherit}button:hover{background:rgb(var(--color-bg-tertiary))}button:focus-visible,a:focus-visible{outline:2px solid rgb(var(--folio-record-ink, var(--color-accent-primary)));outline-offset:3px}button:disabled{opacity:.5;cursor:default}
  .journal-monthbar{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px}.journal-month-switch{display:flex;align-items:center;gap:14px}.journal-month-switch h2{font-size:17px;font-weight:600;min-width:105px;text-align:center}.journal-month-switch button{width:32px;height:32px;display:grid;place-items:center}.journal-month-switch button span{width:20px;height:20px}.journal-date-tools{display:flex;gap:8px}.journal-date-tools button{font-size:12px;padding:7px 12px}
  .journal-desk{display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:28px}.journal-weekdays,.journal-days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}.journal-weekdays{padding:0 0 12px;font-size:11px;color:rgb(var(--color-text-tertiary));text-align:center}.journal-days{gap:5px}.journal-day{position:relative;min-height:88px;border-radius:6px;padding:9px;display:flex;flex-direction:column;align-items:start;gap:5px;font-size:11px;text-align:left;background:rgba(var(--color-bg-secondary),.4)}.journal-day-number{font-size:12px;color:rgb(var(--color-text-tertiary));font-variant-numeric:tabular-nums}.journal-day.has-record{background:rgb(var(--color-bg-secondary));border-color:rgba(var(--color-accent-primary),.27)}.journal-day strong{font-size:11px;font-weight:500;white-space:nowrap;color:rgb(var(--folio-record-ink, var(--color-accent-primary)))}.journal-day[aria-pressed=true]{border-color:rgb(var(--folio-record-ink, var(--color-accent-primary)));box-shadow:inset 0 0 0 1px rgb(var(--folio-record-ink, var(--color-accent-primary)))}.journal-day.is-today .journal-day-number{color:rgb(var(--color-text-primary));font-weight:700;border-bottom:1px solid currentColor}.journal-day--outside{border:0;visibility:hidden}.journal-day-books{display:flex;gap:3px;align-items:center;margin-top:auto}.journal-day-books img{width:24px;height:16px;object-fit:cover;border-radius:2px}.journal-day-books>span{font-size:10px;color:rgb(var(--color-text-tertiary))}
  .journal-day-detail{background:rgb(var(--color-bg-secondary));border:1px solid var(--color-border-primary);border-radius:10px;overflow:hidden;align-self:start;min-width:0}.journal-day-detail>header{padding:24px;border-bottom:1px solid var(--color-border-primary)}.journal-day-detail>header span{font-size:12px;color:rgb(var(--color-text-tertiary))}.journal-day-detail>header h2{font-size:24px;font-weight:500;margin-top:6px}.journal-day-detail>header p{color:rgb(var(--folio-record-ink, var(--color-accent-primary)));font-size:14px;margin-top:12px}.journal-day-list{padding:8px 16px}.journal-game{display:grid;grid-template-columns:60px minmax(0,1fr) 14px;gap:12px;padding:16px 0;color:inherit;text-decoration:none;align-items:center}.journal-game+.journal-game{border-top:1px solid var(--color-border-primary)}.journal-game>img{width:60px;height:60px;object-fit:cover;border-radius:4px}.journal-game>div{min-width:0;display:flex;flex-direction:column;gap:5px}.journal-game strong{font-size:13px;line-height:1.6;font-weight:500;overflow-wrap:anywhere}.journal-game span,.journal-game small{font-size:11px;color:rgb(var(--color-text-tertiary))}.journal-game small{color:rgb(var(--color-text-secondary))}.journal-game>span{width:14px;height:14px}.journal-game:hover strong,.journal-book-list a:hover strong{color:rgb(var(--folio-record-ink, var(--color-accent-primary)))}
  .journal-empty{padding:28px 24px;line-height:1.8;font-size:13px;color:rgb(var(--color-text-tertiary))}.journal-empty>span{width:28px;height:28px;display:block;margin-bottom:12px}.journal-empty small{font-size:12px;display:block;margin-top:12px}.journal-month-games{margin-top:32px}.journal-month-games>header{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}.journal-month-games h2{font-size:16px;font-weight:600}.journal-month-games>header>span{font-size:12px;color:rgb(var(--color-text-tertiary))}.journal-book-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:32px}.journal-book-list a{display:flex;align-items:center;gap:14px;min-width:0;padding:16px 0;border-top:1px solid var(--color-border-primary);color:inherit;text-decoration:none}.journal-book-list img{width:74px;height:52px;object-fit:cover;border-radius:4px}.journal-book-copy{flex:1;min-width:0}.journal-book-copy strong{font-size:13px;font-weight:500;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.journal-book-copy>span{display:block;font-size:11px;color:rgb(var(--color-text-tertiary));margin:5px 0 10px}.journal-book-list a>span{font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}.journal-time-line{height:2px;background:rgb(var(--color-bg-tertiary))}.journal-time-line i{display:block;height:100%;background:rgb(var(--folio-record-ink, var(--color-accent-primary)))}.journal-notice{display:flex;justify-content:space-between;align-items:center;gap:16px;border:1px solid rgba(var(--color-accent-error),.5);border-radius:6px;padding:16px;margin-bottom:24px;font-size:13px}.journal-notice button{padding:8px 12px;white-space:nowrap}
  @media(max-width:1100px){.journal-desk{grid-template-columns:minmax(0,1fr)}.journal-day-detail{display:grid;grid-template-columns:180px minmax(0,1fr)}.journal-day-detail>header{border-bottom:0;border-right:1px solid var(--color-border-primary)}.journal-day-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 16px}.journal-game+.journal-game{border-top:0}}
  @media(max-width:700px){.play-journal{padding:24px 16px}.journal-heading{gap:16px;margin-bottom:24px}.journal-heading h1{font-size:23px}.journal-total strong{font-size:23px}.journal-total small{font-size:10px}.journal-heading p{max-width:130px}.journal-day{min-height:75px;padding:7px 4px}.journal-day strong{font-size:9px}.journal-day-books img{width:20px;height:14px}.journal-day-books img:nth-child(2){display:none}.journal-monthbar{flex-wrap:wrap}.journal-day-detail{display:block}.journal-day-detail>header{padding:18px;border-right:0;border-bottom:1px solid var(--color-border-primary)}.journal-day-list,.journal-book-list{grid-template-columns:1fr}.journal-game+.journal-game{border-top:1px solid var(--color-border-primary)}.journal-book-list img{width:60px;height:48px}}
</style>
