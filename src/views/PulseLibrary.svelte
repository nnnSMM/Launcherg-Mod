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
  const retry = () => { void sidebarCollectionElements.load().catch(cause => reportError("pulse.library.load", cause)); };
  onMount(() => { backgroundState.set({imageUrl:null,opacity:0}); retry(); });
  const cover = (element: CollectionElement) => element.thumbnail ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}` : "/images/dummy_thumbnail.svg";
  const fallback = (event: Event) => { const image = event.currentTarget as HTMLImageElement; if (!image.src.endsWith("/images/dummy_thumbnail.svg")) image.src = "/images/dummy_thumbnail.svg"; };
  const play = async (id: number) => { try { await launchGame(id, !!$admin[id]); } catch (cause) { reportError("pulse.library.play", cause); showErrorToast(getFriendlyErrorMessage(cause,"ゲームの起動に失敗しました")); } };
  const changePage = async (next: number) => { page = next; await tick(); scroller.scrollTo({top:0}); scroller.querySelector<HTMLElement>("h1")?.focus(); };
  const clear = () => { query.set(""); for (const attribute of $currentAttributes) if (attribute.enabled) toggleAttribute(attribute.key); };
</script>

<div class="pulse-library">
  <section class="pulse-library-scroll" aria-label="ゲームライブラリ" bind:this={scroller}>
    <header class="pulse-library-heading"><div><h1 tabindex="-1">ライブラリ</h1><p>{$elements.length} / {$sidebarCollectionElements.length} 作品</p></div>
      {#if isDemoBuild}<details class="pulse-demo"><summary>フォルダ紐づけを試す</summary><DemoMatchingTrial /></details>{/if}
    </header>
    <div class="pulse-search"><Search compact bind:query={$query} bind:order={$currentSortOrder} playStatusAttributes={$currentAttributes.filter(attribute => PLAY_STATUS_KEYS.includes(attribute.key))} otherAttributes={$currentAttributes.filter(attribute => !PLAY_STATUS_KEYS.includes(attribute.key))} on:toggleAttributeEnabled={event => toggleAttribute(event.detail.key)} /></div>
    {#if $query || $currentAttributes.some(attribute => attribute.enabled)}<button type="button" class="pulse-clear" on:click={clear}>検索・絞り込みを解除</button>{/if}
    {#if $loading}<div class="pulse-library-notice" role="status">作品を読み込んでいます…</div>
    {:else if $error}<div class="pulse-library-notice" role="alert"><h2>作品を読み込めませんでした</h2><p>{$error}</p><button type="button" on:click={retry}>再読み込み</button></div>
    {:else if !$sidebarCollectionElements.length}<div class="pulse-library-notice"><h2>最初の作品を登録しましょう</h2><p>上の「ゲーム追加」から、または実行ファイルをドラッグして登録できます。</p></div>
    {:else if !$elements.length}<div class="pulse-library-notice"><h2>条件に合う作品がありません</h2><button type="button" on:click={clear}>すべての作品を見る</button></div>
    {:else}
      <div class="pulse-artworks">
        {#each listing.elements as element (element.id)}
          <article class="pulse-artwork">
            <a class="pulse-artwork-image" href={workPath(element.id,element.gamename)} use:link aria-label={`${element.gamename}の詳細を開く`}><img src={cover(element)} alt="" loading="lazy" on:error={fallback} /></a>
            <div class="pulse-artwork-caption"><div><h2><a href={workPath(element.id,element.gamename)} use:link>{element.gamename}</a></h2>{#if element.brandname}<p>{element.brandname}</p>{/if}</div><button type="button" aria-label={`${element.gamename}を起動`} disabled={$startingGameIds.has(element.id) || !(element.exePath || element.lnkPath)} on:click={() => void play(element.id)}><span class="i-material-symbols-play-arrow-rounded" aria-hidden="true" /></button></div>
            {#if element.totalPlayTimeSeconds > 0 || element.lastPlayAt}<div class="pulse-artwork-record">{#if element.totalPlayTimeSeconds > 0}<span>{formatPlayTime(element.totalPlayTimeSeconds)}</span>{/if}{#if element.lastPlayAt}<span>{formatLastPlayed(element.lastPlayAt)}</span>{/if}</div>{/if}
          </article>
        {/each}
      </div>
      <nav class="pulse-pagination" aria-label="作品一覧のページ"><button type="button" disabled={listing.page === 0} on:click={() => void changePage(listing.page - 1)}>前のページ</button><span>{listing.page + 1} / {listing.pages}</span><button type="button" disabled={listing.page === listing.pages - 1} on:click={() => void changePage(listing.page + 1)}>次のページ</button></nav>
    {/if}
  </section>
  {#if last && !$loading && !$error}
    <section class="pulse-resume" aria-label="最後にプレイした作品">
      <a class="pulse-resume-image" href={workPath(last.id,last.gamename)} use:link><img src={cover(last)} alt={last.gamename} on:error={fallback} /></a>
      <div class="pulse-resume-copy"><small>最後にプレイ {formatLastPlayed(last.lastPlayAt)}</small><h2><a href={workPath(last.id,last.gamename)} use:link>{last.gamename}</a></h2><p>{formatPlayTime(last.totalPlayTimeSeconds)}</p></div>
      <button type="button" disabled={$startingGameIds.has(last.id) || !(last.exePath || last.lnkPath)} on:click={() => last && void play(last.id)}><span class="i-material-symbols-play-arrow-rounded" aria-hidden="true" />{$startingGameIds.has(last.id) ? "起動中…" : "プレイする"}</button>
    </section>
  {/if}
</div>

<style>
  /* Its scroller and resume strip occupy the owning workspace's grid rows. */
  .pulse-library{display:contents}
  .pulse-library-scroll{height:100%;min-height:0;min-width:0;overflow:auto}
  .pulse-artworks{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,270px),1fr))}
  .pulse-artwork,.pulse-artwork-caption>div{min-width:0}
  .pulse-artwork-image{display:block;aspect-ratio:16/10;overflow:hidden}
  .pulse-artwork-image>img{width:100%;height:100%;object-fit:cover}
  .pulse-artwork-caption{display:flex;align-items:start;justify-content:space-between}
  .pulse-artwork-caption button>span{display:block;width:24px;height:24px}
  .pulse-resume{display:flex;align-items:center;min-width:0}
  .pulse-resume-copy{flex:1;min-width:0}
</style>
