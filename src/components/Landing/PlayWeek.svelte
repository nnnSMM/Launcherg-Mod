<script lang="ts">
  import ScreenPreview from "./ScreenPreview.svelte";

  // A fixed week from the public demo, in minutes. Don't read the visitor's saved library.
  const games = {
    38696: { title: "記憶の鍵盤" },
    38631: { title: "魔法少女ノ魔女裁判" },
    27059: { title: "アメイジング・グレイス" },
    39837: { title: "ディメンション凸ラバース!!" },
  };
  const play = (id: keyof typeof games, minutes: number) => ({ id, minutes, ...games[id] });
  const week = [
    [play(38631, 139)],
    [play(38696, 80)],
    [play(27059, 162)],
    [play(38631, 48)],
    [play(38696, 158)],
    [play(27059, 129), play(38631, 32), play(39837, 19)],
    [play(38696, 70), play(38631, 70)],
  ].map((entries, i) => ({
    day: 3 + i,
    weekday: "日月火水木金土"[i],
    total: entries.reduce((sum, entry) => sum + entry.minutes, 0),
    entries,
  }));
  const max = Math.max(...week.map(day => day.total));
  const duration = (minutes: number) => minutes < 60
    ? `${minutes}分`
    : `${Math.floor(minutes / 60)}時間` + (minutes % 60 ? `${minutes % 60}分` : "");

  let selected = week[week.length - 1];
  let current = selected.entries[0];
  $: file = current.id === 38696 ? "work" : `work-${current.id}`;
</script>

<div class="week" class:rose={current.id === 38631}>
  <div class="intro">
    <h2>あの日、何を遊んだ？</h2>
    <p>起動から終了まで、プレイ時間を自動で記録。<br />日付を選ぶと、その日に遊んだ作品がわかります。</p>
  </div>
  <div class="chart">
    <div class="legend">2026年5月<span>デモのプレイ記録</span></div>
    <div class="days" role="group" aria-label="遊んだ日を選択">
      {#each week as day}
        <button type="button" aria-label="5月{day.day}日 {duration(day.total)}" aria-pressed={day === selected}
          on:click={() => { selected = day; current = day.entries[0]; }}>
          <span class="bar" style:height={Math.round(day.total / max * 66) + "px"} />
          <strong>{day.day}</strong>{day.weekday}
        </button>
      {/each}
    </div>
    <div class="log">
      <div class="legend" aria-live="polite">5月{selected.day}日（{selected.weekday}）<span>合計 {duration(selected.total)}</span></div>
      <div role="group" aria-label="作品を選択">
        {#each selected.entries as game}
          <button type="button" aria-pressed={current === game} on:click={() => current = game}>
            <span class="dot" aria-hidden="true" />
            <span>{game.title}</span>
            <strong>{duration(game.minutes)}</strong>
          </button>
        {/each}
      </div>
    </div>
  </div>
  <div class="art" aria-live="polite">
    <ScreenPreview compact title="{current.title}の作品詳細" {file} index={selected.entries.indexOf(current)}
      total={selected.entries.length} select={next => current = selected.entries[next]} />
    <div><strong>{current.title}</strong><span>5月{selected.day}日&emsp;{duration(current.minutes)}</span></div>
  </div>
  <a href="#/stats">デモでプレイ記録を開く<span class="i-iconoir-arrow-right" aria-hidden="true" /></a>
</div>

<style>
  .week {
    --tone: var(--accent);
    --tint: 59, 115, 209;
    display: grid;
    grid-template-columns: minmax(0, .78fr) minmax(0, 1.22fr);
    gap: 20px clamp(40px, 5vw, 76px);
    align-items: center;
  }
  h2 { font-size: clamp(28px, 2.85vw, 39px); font-weight: 700; letter-spacing: -.045em; line-height: 1.4; }
  p { font-size: 15px; color: var(--copy); margin-top: 14px; line-height: 1.95; }
  .legend, .days, button, a { display: flex; align-items: center; }
  .legend { justify-content: space-between; font-size: 15px; font-weight: 650; }
  .legend span { color: var(--muted); font-weight: 500; font-size: 13px; }
  .days { gap: 5px; margin-block: 12px 18px; }
  .days button {
    flex-direction: column;
    justify-content: flex-end;
    width: 100%;
    height: 134px;
    border-radius: 10px;
    font-size: 12px;
    color: var(--muted);
    padding-block: 8px;
  }
  .days strong { margin-top: 5px; color: var(--ink); font-size: 15px; }
  .week.rose { --tone: #f2a1bd; --tint: 218, 49, 116; }
  :global(html[data-theme="light"]) .week.rose { --tone: #ae194d; }
  .bar { border-radius: 5px; width: min(22px, 58%); background: rgba(var(--tint), .72); }
  button { transition: background-color .16s; }
  button:hover { background: var(--line); }
  button[aria-pressed="true"] { background: rgba(var(--tint), .13); color: var(--tone); }
  .days button[aria-pressed="true"] { box-shadow: inset 0 0 0 1px var(--tone); }
  .days button[aria-pressed="true"] .bar { background: var(--tone); }
  .log { border-top: 1px solid var(--line); padding-top: 16px; }
  .log [role="group"] { margin: 9px -8px 0; min-height: 144px; }
  .log button { width: 100%; border-radius: 8px; height: 48px; padding: 0 8px; font-size: 14px; font-weight: 600; gap: 10px; }
  .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--muted); }
  [aria-pressed="true"] .dot { background: var(--tone); }
  .log button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .log strong { font-size: 13px; font-weight: 600; margin-left: auto; flex: none; }
  a { gap: 8px; min-height: 44px; width: fit-content; font-weight: 650; color: var(--accent); }
  a:hover { text-decoration: underline; text-underline-offset: 4px; }
  .art {
    grid-row: 1 / 4;
    grid-column: 2;
    min-width: 0;
  }
  .art div { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 18px; font-size: 15px; }
  .art span { color: var(--copy); flex: none; font-size: 14px; }
  strong { font-weight: 650; }
  @media (max-width: 900px) {
    .week { grid-template-columns: minmax(0, 1fr); max-width: 540px; margin: auto; gap: 18px; }
    .intro p { font-size: 15px; }
    .log [role="group"] { min-height: 0; }
    .art { grid-column: 1; grid-row: auto; }
    .art div { flex-wrap: wrap; margin-top: 12px; gap: 2px 8px; }
    .art span { font-size: 13px; }
    .log button { gap: 8px; font-size: 13px; }
    a { margin: auto; font-size: 14px; }
  }
</style>
