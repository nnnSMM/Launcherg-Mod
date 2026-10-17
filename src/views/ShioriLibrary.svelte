<script lang="ts">
  import { onMount, tick } from "svelte";
  import { derived, get } from "svelte/store";
  import { link } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import Search from "@/components/Sidebar/Search.svelte";
  import DemoMatchingTrial from "@/components/Home/DemoMatchingTrial.svelte";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { query } from "@/store/query";
  import { currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";
  import { PLAY_STATUS_KEYS } from "@/components/Sidebar/searchAttributes";
  import { search } from "@/components/Sidebar/search";
  import { collectionElementsToOptions, useFilter } from "@/lib/filter";
  import { backgroundState } from "@/store/background";
  import { launchGame, startingGameIds } from "@/store/startProcessMap";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { showErrorToast } from "@/lib/toast";
  import { workPath } from "@/lib/routeHelper";
  import { formatLastPlayed, formatPlayTime, localStorageWritable } from "@/lib/utils";
  import { latestPlayed, libraryPage } from "@/lib/pulseLibraryModel";
  import type { CollectionElement } from "@/lib/types";
  const loading = sidebarCollectionElements.loading;
  const error = sidebarCollectionElements.error;
  const options = derived(sidebarCollectionElements, collectionElementsToOptions);
  const {filtered} = useFilter(query, options, () => get(options));
  const elements = derived([filtered, currentAttributes, currentSortOrder], ([matches, attributes, order]) => search(matches, attributes, order).flatMap(group => group.elements));
  const admin = localStorageWritable<Record<number, boolean>>("play-admin-cache", {});
  let page = 0;
  let previousFilter = "";
  let scroller: HTMLElement;
  const isDemoBuild = __PUBLIC_DEMO_BUILD__;
  $: last = latestPlayed($sidebarCollectionElements);
  $: filter = `${$query}:${$currentSortOrder}:${$currentAttributes.map(attribute => attribute.enabled).join()}:${$elements.map(element => element.id).join()}`;
  $: if (filter !== previousFilter) { previousFilter = filter; page = 0; }
  $: listing = libraryPage($elements, page);
  const retry = () => { void sidebarCollectionElements.load().catch(cause => reportError("shiori.library.load", cause)); };
  onMount(() => { backgroundState.set({imageUrl:null,opacity:0}); retry(); });
  const cover = (element: CollectionElement) => element.thumbnail ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}` : "/images/dummy_thumbnail.svg";
  const fallback = (event: Event) => { const image = event.currentTarget as HTMLImageElement; if (!image.src.endsWith("/images/dummy_thumbnail.svg")) image.src = "/images/dummy_thumbnail.svg"; };
  const play = async (id: number) => { try { await launchGame(id, !!$admin[id]); } catch (cause) { reportError("shiori.library.play", cause); showErrorToast(getFriendlyErrorMessage(cause,"ゲームの起動に失敗しました")); } };
  const changePage = async (next: number) => { page = next; await tick(); scroller.scrollTo({top:0}); scroller.querySelector<HTMLElement>("h1")?.focus(); };
  const clear = () => { query.set(""); for (const attribute of $currentAttributes) if (attribute.enabled) toggleAttribute(attribute.key); };
</script>

<section class="shiori-library" aria-label="作品棚" bind:this={scroller}>
  <div class="shiori-library-inner">
    <header class="shiori-library-heading"><div><p class="shiori-eyebrow">わたしの作品書庫</p><h1 tabindex="-1">今日も、物語の続きを。</h1></div><span>{$sidebarCollectionElements.length} 作品</span></header>
    {#if last && !$loading && !$error}
      <section class="shiori-resume" aria-label="続きを遊ぶ">
        <a class="shiori-resume-cover" href={workPath(last.id,last.gamename)} use:link aria-label={`${last.gamename}の詳細を開く`}><img src={cover(last)} alt={`${last.gamename}の表紙`} on:error={fallback} /></a>
        <div class="shiori-resume-copy"><p class="shiori-eyebrow">続きを遊ぶ</p><h2><a href={workPath(last.id,last.gamename)} use:link>{last.gamename}</a></h2><p>{last.brandname}</p><dl><div><dt>最終プレイ</dt><dd>{formatLastPlayed(last.lastPlayAt)}</dd></div><div><dt>プレイ時間</dt><dd>{formatPlayTime(last.totalPlayTimeSeconds)}</dd></div></dl></div>
        <div class="shiori-resume-action"><button class="shiori-play" type="button" disabled={$startingGameIds.has(last.id) || !(last.exePath || last.lnkPath)} on:click={() => last && void play(last.id)}><span class="i-material-symbols-play-arrow-rounded" aria-hidden="true" />{$startingGameIds.has(last.id) ? "起動中…" : "続きを遊ぶ"}</button>{#if !(last.exePath || last.lnkPath)}<p>起動先が未登録です。<a href={workPath(last.id,last.gamename)} use:link>作品詳細で設定</a></p>{/if}</div>
      </section>
    {/if}
    <section class="shiori-shelf" aria-label="すべての作品">
      <header class="shiori-shelf-heading"><h2>作品棚</h2><p aria-live="polite">{$elements.length} / {$sidebarCollectionElements.length} 作品</p></header>
      <div class="shiori-search"><Search compact bind:query={$query} bind:order={$currentSortOrder} playStatusAttributes={$currentAttributes.filter(attribute => PLAY_STATUS_KEYS.includes(attribute.key))} otherAttributes={$currentAttributes.filter(attribute => !PLAY_STATUS_KEYS.includes(attribute.key))} on:toggleAttributeEnabled={event => toggleAttribute(event.detail.key)} /></div>
      {#if $query || $currentAttributes.some(attribute => attribute.enabled)}<button type="button" class="shiori-clear" on:click={clear}>検索・絞り込みを解除</button>{/if}
      {#if $loading}
        <div role="status" aria-label="作品を読み込み中"><span class="sr-only">作品を読み込んでいます…</span><div class="shiori-artworks" aria-hidden="true">{#each [1,2,3,4] as placeholder}<div class="shiori-skeleton"><div></div><span></span><small></small></div>{/each}</div></div>
      {:else if $error}<div class="shiori-notice" role="alert"><h3>作品を読み込めませんでした</h3><p>{$error}</p><button type="button" on:click={retry}>再読み込み</button></div>
      {:else if !$sidebarCollectionElements.length}<div class="shiori-notice"><p class="shiori-eyebrow">はじめての作品棚</p><h2>好きな作品を、この書庫に。</h2><p>ゲームのフォルダから、または一作品ずつ追加できます。</p><button class="shiori-play" type="button" on:click={() => window.dispatchEvent(new CustomEvent("launcherg-open-import"))}>作品を追加する</button><p>実行ファイルをこの画面にドラッグしても登録できます。</p></div>
      {:else if !$elements.length}<div class="shiori-notice"><h3>条件に合う作品がありません</h3><p>検索語やプレイ状態を変えると、ほかの作品を探せます。</p><button type="button" on:click={clear}>すべての作品を見る</button></div>
      {:else}
        <div class="shiori-artworks">
          {#each listing.elements as element (element.id)}
            <article class="shiori-artwork">
              <a class="shiori-artwork-image" href={workPath(element.id,element.gamename)} use:link aria-label={`${element.gamename}の詳細を開く`}><img src={cover(element)} alt={`${element.gamename}の表紙`} loading="lazy" on:error={fallback} /></a>
              <div class="shiori-artwork-caption"><h3><a href={workPath(element.id,element.gamename)} use:link>{element.gamename}</a></h3><p>{element.brandname || "ブランド未登録"}</p></div>
              <div class="shiori-artwork-foot"><span>{element.totalPlayTimeSeconds ? formatPlayTime(element.totalPlayTimeSeconds) : "未プレイ"}</span><button type="button" aria-label={`${element.gamename}を起動`} disabled={$startingGameIds.has(element.id) || !(element.exePath || element.lnkPath)} on:click={() => void play(element.id)}><span class="i-material-symbols-play-arrow-rounded" aria-hidden="true" />{$startingGameIds.has(element.id) ? "起動中…" : "起動"}</button></div>
              {#if !(element.exePath || element.lnkPath)}<p class="shiori-unavailable">起動先が未登録です。<a href={workPath(element.id,element.gamename)} use:link>設定する</a></p>{/if}
            </article>
          {/each}
        </div>
        <nav class="shiori-pagination" aria-label="作品一覧のページ"><button type="button" disabled={listing.page === 0} on:click={() => void changePage(listing.page - 1)}>前のページ</button><span>{listing.page + 1} / {listing.pages}</span><button type="button" disabled={listing.page === listing.pages - 1} on:click={() => void changePage(listing.page + 1)}>次のページ</button></nav>
      {/if}
    </section>
    {#if isDemoBuild}<details class="shiori-demo"><summary>フォルダ紐づけを試す</summary><DemoMatchingTrial /></details>{/if}
  </div>
</section>

<style>
  .shiori-library{height:100%;min-height:0;min-width:0;overflow:auto}
  .shiori-library-inner{max-width:1280px;margin:auto}
  .shiori-resume{display:grid;grid-template-columns:minmax(120px,240px) minmax(0,1fr) auto;align-items:center}
  .shiori-resume-cover{display:flex;align-items:center;justify-content:center;height:210px;min-width:0}
  .shiori-resume-cover img{height:100%;width:100%;object-fit:contain}
  .shiori-resume-copy,.shiori-artwork{min-width:0}
  .shiori-artworks{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr))}
  .shiori-artwork{display:flex;flex-direction:column}
  .shiori-artwork-image{display:flex;align-items:center;justify-content:center;aspect-ratio:4/3;overflow:hidden}
  .shiori-artwork-image img{width:100%;height:100%;object-fit:contain}
  .shiori-artwork-foot{margin-top:auto;display:flex;align-items:center;justify-content:space-between}
  @media(max-width:1000px){.shiori-resume{grid-template-columns:150px minmax(0,1fr)}.shiori-resume-action{grid-column:2}.shiori-resume-cover{grid-row:1/3}}
  @media(max-width:520px){.shiori-resume{grid-template-columns:90px minmax(0,1fr)}.shiori-resume-cover{height:140px}.shiori-artworks{grid-template-columns:minmax(0,1fr)}}
</style>
