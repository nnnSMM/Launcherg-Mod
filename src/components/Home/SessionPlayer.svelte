<script lang="ts">
  import { sharpCover } from "@/lib/sharpCover";
  import { createEventDispatcher } from "svelte";
  import { link } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import type { CollectionElement } from "@/lib/types";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import { workPath } from "@/lib/routeHelper";

  export let selected: CollectionElement | null;
  export let loading = false;
  export let error: string | null = null;
  export let startingIds: Set<number>;
  export let resume = false;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  const cover = (element: CollectionElement) => element.thumbnail ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}` : "/images/dummy_thumbnail.svg";
  const fallback = (event: Event) => { const image = event.currentTarget as HTMLImageElement; if (!image.src.endsWith("/images/dummy_thumbnail.svg")) image.src = "/images/dummy_thumbnail.svg"; };
</script>

<section class="session-player" class:resume-player={resume} aria-label={resume ? "最後にプレイした作品" : "選択した作品の操作"} aria-live="polite">
  {#if loading}
    <p role="status">作品を読み込んでいます…</p>
  {:else if error}
    <p role="alert">作品を読み込めませんでした：{error}</p>
  {:else if selected}
    {#key selected.id}
      <img use:sharpCover={selected} src={cover(selected)} alt="" on:error={fallback} />
      <div class="session-player-copy">{#if resume}<small class="resume-caption">最後にプレイ · {formatLastPlayed(selected.lastPlayAt)}</small>{/if}<h2><a href={workPath(selected.id, selected.gamename)} use:link>{selected.gamename}</a></h2><p>{selected.brandname} <span>累計 {formatPlayTime(selected.totalPlayTimeSeconds)}</span></p>{#if !(selected.exePath || selected.lnkPath)}<p>詳細画面で実行ファイルを登録してください。</p>{/if}</div>
      <div class="session-player-actions"><a href={workPath(selected.id, selected.gamename)} use:link>詳細を開く</a><button type="button" class="session-primary-play" disabled={startingIds.has(selected.id) || !(selected.exePath || selected.lnkPath)} on:click={() => selected && dispatch("play", { id: selected.id })}><span class="i-material-symbols-play-arrow-rounded" aria-hidden="true" />{startingIds.has(selected.id) ? "起動中…" : "プレイする"}</button></div>
    {/key}
  {:else}
    <p>{resume ? "まだプレイ記録がありません。作品を遊ぶと、ここから続きを開けます。" : "作品を選ぶと、ここから起動できます。"}</p>
  {/if}
</section>

<style>
  .resume-player{position:sticky;bottom:0;z-index:20;display:flex;align-items:center;gap:18px;min-height:90px;padding:16px 28px;border-top:1px solid var(--color-border-primary);background:rgb(var(--color-bg-secondary))}
  .resume-caption{display:block;color:rgb(var(--color-text-tertiary));font-size:10px;margin-bottom:6px}
  .resume-player>img{width:48px;height:58px;object-fit:contain}
  .resume-player .session-player-copy{flex:1;min-width:0}
  .resume-player h2{overflow:hidden;font-size:14px;font-weight:600;text-overflow:ellipsis;white-space:nowrap}
  .resume-player p{margin-top:6px;color:rgb(var(--color-text-tertiary));font-size:11px}
  .resume-player .session-player-copy p{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .resume-player .session-player-copy p span{margin-left:16px}
  .resume-player .session-player-actions{display:flex;flex-shrink:0;align-items:center;gap:20px;font-size:12px}
  .resume-player .session-player-actions>a{padding:10px 0}
  .resume-player .session-primary-play{display:flex;align-items:center;gap:6px;padding:12px 24px;background:rgb(var(--color-accent-primary));color:rgb(var(--session-action-text))!important;font-size:13px!important}
  .resume-player .session-primary-play:not(:disabled):hover{background:rgb(var(--color-accent-primary-hover))}
  .resume-player .session-primary-play:disabled{color:rgb(var(--color-text-tertiary))!important;background:rgb(var(--color-bg-disabled));cursor:not-allowed}.resume-player :is(a,button):focus-visible{outline:2px solid rgb(var(--folio-record-ink,var(--color-accent-accent)));outline-offset:3px}.resume-player .session-primary-play>span{width:18px;height:18px;flex-shrink:0}
  @media(max-width:849px){.resume-player{gap:12px;padding:12px 20px}.resume-player .session-player-actions{gap:12px}.resume-player .session-primary-play{padding:12px 16px}}
  @media(max-width:650px){.resume-player{flex-wrap:wrap;gap:8px 12px;padding:12px 16px}.resume-player>img{width:36px;height:40px}.resume-player h2{font-size:12px}.resume-player .session-player-copy p span{margin-left:8px}.resume-player .session-player-actions{width:100%;justify-content:space-between}.resume-player .session-primary-play{padding:10px 20px}}
</style>
