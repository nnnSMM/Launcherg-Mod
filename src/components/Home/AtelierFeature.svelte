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
  const playFeatured = () => {
    if (featured) dispatch("play", { id: featured.id });
  };
  const cover = (element: CollectionElement) => element.thumbnail
    ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}`
    : "/images/dummy_thumbnail.svg";
  const fallback = (event: Event) => {
    (event.currentTarget as HTMLImageElement).src = "/images/dummy_thumbnail.svg";
  };
</script>

<div class="atelier-reading-desk">
  {#if featured}
    {#key featured.id}
    <section class="atelier-feature" aria-label={shortcut ? "ショートカットのゲーム" : "前回遊んだゲーム"}>
      <div class="atelier-section-label"><span>{shortcut ? "ショートカット" : "つづきから"}</span><span>{featured.brandname}</span></div>
      <a class="atelier-feature-art" href={workPath(featured.id, featured.gamename)} use:link aria-label={`${featured.gamename}の詳細`}>
        <img use:sharpCover={featured} src={cover(featured)} alt={featured.gamename} on:error={fallback} />
      </a>
      <div class="atelier-feature-copy">
        <h2><a href={workPath(featured.id, featured.gamename)} use:link>{featured.gamename}</a></h2>
        <div class="atelier-feature-footer">
          <div class="atelier-feature-record">
            <span>{featured.lastPlayAt ? formatLastPlayed(featured.lastPlayAt) : "まだ遊んでいません"}</span>
            <strong>{formatPlayTime(featured.totalPlayTimeSeconds)}</strong>
          </div>
          <Button text={startingIds.has(featured.id) ? "起動中…" : "プレイする"} leftIcon="i-material-symbols-play-arrow-rounded" variant="primary" appendClass="atelier-play" disabled={startingIds.has(featured.id) || !(featured.exePath || featured.lnkPath)} on:click={playFeatured} />
        </div>
        {#if !(featured.exePath || featured.lnkPath)}<p class="atelier-path-hint">詳細画面で実行ファイルを登録すると起動できます。</p>{/if}
      </div>
    </section>
    {/key}
  {/if}
  {#if recent.length > 0}
    <section class="atelier-recent" aria-label="最近の履歴">
      <div class="atelier-section-label"><h2>最近の履歴</h2><span>{recent.length} 作品</span></div>
      <div class="atelier-recent-list" role="region" aria-label="最近遊んだ作品一覧">
        {#each recent as element, index (element.id)}
          <div class="atelier-recent-item">
            <span class="atelier-recent-number" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
            <a class="atelier-recent-link" href={workPath(element.id, element.gamename)} use:link>
              <img use:sharpCover={element} src={cover(element)} alt="" loading="lazy" on:error={fallback} />
              <span><strong>{element.gamename}</strong><small>{formatLastPlayed(element.lastPlayAt)}</small></span>
            </a>
            {#if element.exePath || element.lnkPath}
              <button type="button" aria-label={`${element.gamename}を起動`} disabled={startingIds.has(element.id)} on:click={() => dispatch("play", { id: element.id })}>
                <span aria-hidden="true" class={startingIds.has(element.id) ? "i-material-symbols-progress-activity animate-spin" : "i-material-symbols-play-arrow-rounded"} />
              </button>
            {/if}
          </div>
        {/each}
      </div>
    </section>
  {/if}
</div>
