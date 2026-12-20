<script lang="ts">
  import { sharpCover } from "@/lib/sharpCover";
  import { createEventDispatcher } from "svelte";
  import { link } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import type { CollectionElement } from "@/lib/types";
  import { workPath } from "@/lib/routeHelper";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import Button from "@/components/UI/Button.svelte";

  export let featured: CollectionElement | null;
  export let recent: CollectionElement[];
  export let shortcut = false;
  export let startingIds: Set<number>;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  let selectedId: number | null = null;
  $: if (selectedId !== null && !recent.some(element => element.id === selectedId)) selectedId = null;
  $: selected = recent.find(element => element.id === selectedId) ?? featured ?? recent[0] ?? null;
  const cover = (element: CollectionElement) => element.thumbnail
    ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}`
    : "/images/dummy_thumbnail.svg";
  const fallback = (event: Event) => {
    (event.currentTarget as HTMLImageElement).src = "/images/dummy_thumbnail.svg";
  };
</script>

{#if selected || recent.length}
  <div class="index-desk" class:index-desk-solo={recent.length === 0}>
    {#if recent.length}
      <section class="index-history" aria-label="最近の履歴">
        <header><h2>最近の履歴</h2><span>{recent.length} 作品</span></header>
        <!-- Focus allows arrow/PageDown scrolling of this independent region. -->
        <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
        <div class="index-history-scroll" role="region" aria-label="最近遊んだ作品一覧" tabindex="0">
          {#each recent as element (element.id)}
            <div class="index-history-item" class:chosen={selected?.id === element.id}>
              <button type="button" class="index-preview-choice" aria-label={`${element.gamename}をプレビュー`} aria-pressed={selected?.id === element.id} on:click={() => selectedId = element.id}>
                <img use:sharpCover={element} src={cover(element)} alt="" loading="lazy" on:error={fallback} />
                <span><strong>{element.gamename}</strong><small>{formatLastPlayed(element.lastPlayAt)}</small></span>
              </button>
              <a class="index-history-detail" href={workPath(element.id, element.gamename)} use:link aria-label={`${element.gamename}の詳細`}><span class="i-material-symbols-arrow-outward-rounded" aria-hidden="true" /></a>
              {#if element.exePath || element.lnkPath}
                <button type="button" class="index-history-play" aria-label={`${element.gamename}を起動`} disabled={startingIds.has(element.id)} on:click={() => dispatch("play", { id: element.id })}>
                  <span class={startingIds.has(element.id) ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-play-arrow-rounded"} aria-hidden="true" />
                </button>
              {/if}
            </div>
          {/each}
        </div>
      </section>
    {/if}
    {#if selected}
      {#key selected.id}
        <section class="index-preview" aria-label="選んだ作品">
          <div class="index-preview-copy">
            <div class="index-preview-label">
              <span>{shortcut && selected.id === featured?.id ? "ショートカット" : "つづきから"}</span>
              {#if shortcut && selected.id !== featured?.id}<button type="button" on:click={() => selectedId = null}>ショートカットへ戻る</button>{/if}
            </div>
            <p class="index-preview-brand">{selected.brandname}</p>
            <h2><a href={workPath(selected.id, selected.gamename)} use:link>{selected.gamename}</a></h2>
            <dl class="index-preview-record"><div><dt>累計プレイ</dt><dd>{formatPlayTime(selected.totalPlayTimeSeconds)}</dd></div><div><dt>最終プレイ</dt><dd>{selected.lastPlayAt ? formatLastPlayed(selected.lastPlayAt) : "未プレイ"}</dd></div></dl>
            <div class="index-preview-actions">
              <Button text={startingIds.has(selected.id) ? "起動中…" : "プレイする"} leftIcon="i-material-symbols-play-arrow-rounded" variant="primary" appendClass="index-primary-play" disabled={startingIds.has(selected.id) || !(selected.exePath || selected.lnkPath)} on:click={() => selected && dispatch("play", { id: selected.id })} />
              <a href={workPath(selected.id, selected.gamename)} use:link>詳細を開く <span class="i-material-symbols-arrow-outward-rounded" aria-hidden="true" /></a>
            </div>
            {#if !(selected.exePath || selected.lnkPath)}<p class="index-path-hint">詳細画面で実行ファイルを登録すると起動できます。</p>{/if}
          </div>
          <a class="index-preview-art" href={workPath(selected.id, selected.gamename)} use:link aria-label={`${selected.gamename}のカバーから詳細を開く`}><img use:sharpCover={selected} src={cover(selected)} alt={selected.gamename} on:error={fallback} /></a>
        </section>
      {/key}
    {/if}
  </div>
{/if}
