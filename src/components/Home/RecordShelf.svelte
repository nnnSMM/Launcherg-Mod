<script lang="ts">
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { createEventDispatcher } from "svelte";
  import { link } from "svelte-spa-router";
  import { workPath } from "@/lib/routeHelper";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import type { CollectionElement } from "@/lib/types";
  import { trackingState } from "@/store/trackingState";

  export let games: CollectionElement[];
  export let shortcutId: number | null;
  export let startingIds: ReadonlySet<number>;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();

  let selection: number | undefined;
  let shelfWidth = 0;
  let rail: HTMLDivElement;
  $: index = Math.max(0, games.findIndex(game => game.id === selection));
  $: game = games[index];
  $: running = $trackingState?.sessions.some(s => s.gameId === game.id && s.phase === "tracking");
  const number = (i: number) => String(i).padStart(2, "0");
  const cover = (item: CollectionElement) => item.thumbnail
    ? `${convertFileSrc(item.thumbnail)}?v=${item.updatedAt}`
    : "/images/dummy_thumbnail.svg";
  function fallback(event: Event) {
    const image = event.currentTarget as HTMLImageElement;
    if (!image.src.endsWith("/images/dummy_thumbnail.svg")) image.src = "/images/dummy_thumbnail.svg";
  }
  function select(i: number) {
    const next = (i + games.length) % games.length;
    selection = games[next].id;
    rail.children[next]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
</script>

<section aria-label="ピックアップ" bind:clientWidth={shelfWidth} style="container-type:inline-size" class:compact={shelfWidth <= 660} class:tiny={shelfWidth < 340}>
  <div class="sleeve">
    <div class="print">
      <div class="edition">
        <span class="bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        {game.id === shortcutId ? "ショートカット" : game.lastPlayAt ? "最近プレイしたゲーム" : "ピックアップ"}
      </div>
      <div class="info" aria-live="polite">
        <p class="brand">{game.brandname || "—"}</p>
        <h1 class:long={game.gamename.length > 23} title={game.gamename}>{game.gamename}</h1>
        <div class="history">
          {#if game.lastPlayAt}<span>最終プレイ&ensp;{formatLastPlayed(game.lastPlayAt)}</span>{/if}
          {#if game.totalPlayTimeSeconds > 0}<span>累計&ensp;{formatPlayTime(game.totalPlayTimeSeconds)}</span>{/if}
        </div>
      </div>
      <div class="actions">
        {#if game.exePath || game.lnkPath}
          <button class="play" disabled={startingIds.has(game.id)} on:click={() => dispatch("play", { id: game.id })}>
            <span class="i-material-symbols-play-arrow-rounded text-xl"></span>
            {startingIds.has(game.id) ? "起動中…" : running ? "前面に表示" : "プレイ"}
          </button>
        {/if}
        <a class="details" href={workPath(game.id,game.gamename)} use:link>作品詳細 <span aria-hidden="true">↗</span></a>
      </div>
    </div>
    {#key game.id}
      <a class="art" aria-label={game.gamename + "の詳細"} href={workPath(game.id,game.gamename)} use:link>
        <span class="disc" aria-hidden="true"><span>{number(index + 1)}</span></span>
        <span class="jacket"><img src={cover(game)} alt="" on:error={fallback} /></span>
      </a>
    {/key}
    <span class="catalog" aria-hidden="true">LG — {number(index + 1)} / {number(games.length)}</span>
  </div>
  {#if games.length > 1}
    <div class="selector">
      <button aria-label="前の作品" on:click={() => select(index - 1)}><span class="i-material-symbols-chevron-left-rounded"></span></button>
      <div class="rail" bind:this={rail} style:--items={Math.max(1, Math.floor((shelfWidth - 46) / 156))}>
        {#each games as item,i (item.id)}
          <button aria-pressed={item.id === game.id} title={item.gamename} on:click={() => select(i)}>
            <img src={cover(item)} alt="" on:error={fallback} />
            <span>{item.gamename}</span>
          </button>
        {/each}
      </div>
      <button aria-label="次の作品" on:click={() => select(index + 1)}><span class="i-material-symbols-chevron-right-rounded"></span></button>
    </div>
  {/if}
</section>

<style>
  button { background:transparent; color:inherit; }
  .sleeve {
    position:relative; isolation:isolate; overflow:hidden; color:#201e1a;
    background:#ff7045; border-radius:10px;
  }
  .sleeve::before {
    content:""; position:absolute; inset:0; z-index:-1;
    background:radial-gradient(#361c1160 .65px,transparent .85px) 0 0 / 4px 4px;
    mask-image:linear-gradient(105deg,transparent 36%,black 100%);
  }
  .print { width:55%; padding:clamp(24px,3.6cqw,54px); min-height:clamp(290px,32cqw,406px); display:flex; flex-direction:column; justify-content:space-between; gap:20px; }
  .edition,.actions,.history,.play,.details,.selector,.rail,.rail button { display:flex; align-items:center; }
  .edition { gap:9px; font-size:12px; letter-spacing:.08em; font-weight:750; }
  .bars { height:18px; display:flex; gap:2px; align-items:center; }
  .bars i { width:3px; height:45%; background:currentColor; }
  .bars i:nth-child(even) { height:75%; }
  .bars i:nth-child(3) { height:100%; }
  .brand { font-size:14px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  h1 { margin:6px 0 12px; font-size:clamp(28px,3.65cqw,50px); line-height:1.2; font-weight:900; letter-spacing:-.045em; overflow-wrap:anywhere; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
  h1.long { font-size:clamp(24px,2.85cqw,40px); }
  .history { gap:5px 20px; flex-wrap:wrap; font-size:12px; font-weight:600; }
  .history:empty { display:none; }
  .actions { gap:18px; flex-wrap:wrap; }
  .play,.details { gap:7px; font-size:14px; font-weight:700; min-height:42px; }
  .play { justify-content:center; background:#1d1c1a; color:#fffaf2; min-width:128px; padding:0 18px; border-radius:6px; }
  .play:hover { background:#38302d; }
  .play:disabled { cursor:wait; opacity:.7; }
  .details:hover { text-decoration:underline; }
  .catalog { position:absolute; bottom:14px; right:20px; font:700 11px/1 monospace; letter-spacing:.1em; }
  .art { position:absolute; width:min(41%,540px); aspect-ratio:1.58; right:4.5%; top:49%; transform:translateY(-50%); }
  .disc,.jacket { position:absolute; height:100%; aspect-ratio:1; box-shadow:0 12px 18px -6px #37180688,0 2px 5px #32170748; }
  .disc {
    right:0; border-radius:50%; display:grid; place-items:center;
    background:repeating-radial-gradient(transparent 0 1px,#0005 1.4px 2px,transparent 2.4px 3px),
      conic-gradient(from 25deg,#141313,#555 12%,#151414 22%,#252524 35%,#111 47%,#62625f 60%,#151515 74%,#303030 92%,#141313);
    border:4px solid #191817; transition:transform .5s ease;
  }
  .disc span { display:grid; place-items:center; width:36%; aspect-ratio:1; border-radius:50%; background:#f5e6bf; border:5px double #171612; font:900 clamp(10px,1.4cqw,19px) monospace; padding-left:17%; }
  .jacket { transform:rotate(-5deg); background:#e0d7c9; overflow:hidden; border-radius:2px; transition:transform .35s; }
  .jacket::after { content:""; position:absolute; inset:0; background:linear-gradient(90deg,#0002,transparent 1%,#fff4 2%,#0002 3%,transparent 4%),linear-gradient(130deg,#fff2,transparent 45%); box-shadow:inset 0 0 0 1px #fff3; }
  .jacket img { width:100%; height:100%; object-fit:cover; }
  .art:hover .jacket { transform:rotate(-2deg) translateX(-3%); }
  .art:hover .disc { transform:rotate(24deg); }
  .selector { gap:10px; padding:15px 0; border-bottom:1px solid var(--color-border-primary); }
  .selector>button { display:grid; place-items:center; height:38px; min-width:28px; font-size:22px; border-radius:5px; }
  .rail { flex:1; gap:8px; overflow-x:auto; scrollbar-width:none; scroll-snap-type:x proximity; }
  .rail button { flex:0 0 calc((100% + 8px) / var(--items) - 8px); min-width:0; padding:5px; border:1px solid transparent; gap:10px; border-radius:6px; scroll-snap-align:start; color:rgb(var(--color-text-secondary)); }
  .rail img { width:38px; height:38px; border-radius:3px; object-fit:cover; }
  .rail button span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:12px; font-weight:600; }
  .rail button:hover,.selector>button:hover { background:rgb(var(--color-bg-tertiary)); }
  .rail button[aria-pressed=true] { border-color:var(--record-ink); color:rgb(var(--color-text-primary)); background:rgb(var(--color-bg-secondary)); }
  .rail button:focus-visible { outline-offset:-3px; }
  @media (prefers-reduced-motion:no-preference) {
    .art { animation:slide-in .32s ease-out; }
    .rail { scroll-behavior:smooth; }
  }
  @media (prefers-reduced-motion:reduce) { .disc,.jacket { transition:none; } }
  @keyframes slide-in { from { opacity:.65; translate:12px 0; } }

  .compact .print { width:100%; min-height:0; padding:20px; gap:16px; }
  .compact .info { width:58%; }
  .compact .art { width:36%; top:45%; }
  .compact .catalog { display:none; }
  .compact h1, .compact h1.long { font-size:clamp(19px,4.5cqw,26px); }
  .compact .history { display:block; }
  .compact .history span { display:block; font-size:11px; }
  .compact .selector { gap:2px; }
  .compact .play { min-width:104px; }
  .tiny .art { display:none; }
  .tiny .info { width:100%; }
</style>
