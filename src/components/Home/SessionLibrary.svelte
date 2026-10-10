<script lang="ts">
  import { createEventDispatcher, tick } from "svelte";
  import { link } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import type { CollectionElement } from "@/lib/types";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import { workPath } from "@/lib/routeHelper";
  import { playNext, resolvePlayNext } from "@/store/playNext";
  import Search from "@/components/Sidebar/Search.svelte";
  import DemoMatchingTrial from "./DemoMatchingTrial.svelte";
  import { query } from "@/store/query";
  import { currentAttributes, currentSortOrder, toggleAttribute } from "@/store/viewSettings";
  import { PLAY_STATUS_KEYS } from "@/components/Sidebar/searchAttributes";


  export let collection: CollectionElement[];
  export let elements: CollectionElement[];
  export let recent: CollectionElement[];
  export let featured: CollectionElement | null;
  export let loading = false;
  export let error: string | null = null;
  export let startingIds: Set<number>;
  const dispatch = createEventDispatcher<{ play: { id: number }; retry: void }>();
  let selectedId: number | null = null;
  let mode: "all" | "recent" | "next" = "all";
  let page = 0;
  let previousFilter = "";
  let queueOpen = window.innerWidth >= 850;
  let catalogue: HTMLElement;
  const pageSize = 24;
  const isDemoBuild = __PUBLIC_DEMO_BUILD__;
  $: queued = resolvePlayNext($playNext, collection);
  $: queuedIds = queued.map(element => element.id);
  $: shownIds = new Set(elements.map(element => element.id));
  $: shownQueue = queued.filter(element => shownIds.has(element.id));
  $: selected = collection.find(element => element.id === selectedId) ?? featured ?? collection[0] ?? null;
  $: visible = mode === "recent" ? recent : mode === "next" ? shownQueue : elements;
  $: filter = `${mode}:${$query}:${$currentAttributes.map(attribute => attribute.enabled).join()}:${visible.map(element => element.id).join()}`;
  $: if (previousFilter !== filter) { previousFilter = filter; page = 0; }
  $: pages = Math.max(1, Math.ceil(visible.length / pageSize));
  $: currentPage = Math.min(page, pages - 1);
  $: pageElements = visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const cover = (element: CollectionElement) => element.thumbnail ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}` : "/images/dummy_thumbnail.svg";
  const fallback = (event: Event) => { (event.currentTarget as HTMLImageElement).src = "/images/dummy_thumbnail.svg"; };
  const clearFilters = () => {
    query.set("");
    for (const attribute of $currentAttributes) if (attribute.enabled) toggleAttribute(attribute.key);
  };
  const changePage = async (next: number) => {
    page = next;
    await tick();
    catalogue?.scrollTo({ top: 0 });
    catalogue?.querySelector<HTMLElement>("#session-collection-heading")?.focus();
  };
</script>

<div class="session-library">
  <details class="session-queue" bind:open={queueOpen}>
    <summary>次に遊ぶ <span>{queued.length}</span><span class="i-material-symbols-expand-more-rounded" aria-hidden="true" /></summary>
    <div class="session-queue-body">
      <p class="session-queue-note">遊びたい順に並べる、あなたのリスト。</p>
      {#if queued.length === 0}
        <p class="session-queue-empty">作品の「次に遊ぶに追加」で、ここに保存できます。</p>
      {:else}
        <ol>
          {#each queued as element, index (element.id)}
            <li class:chosen={selected?.id === element.id}>
              <button type="button" class="session-queue-select" aria-label={`${element.gamename}を選択`} aria-pressed={selected?.id === element.id} on:click={() => selectedId = element.id}>
                <span class="session-position">{index + 1}</span><img src={cover(element)} alt="" loading="lazy" on:error={fallback} /><strong>{element.gamename}</strong>
              </button>
              <div class="session-queue-controls">
                <button type="button" aria-label={`${element.gamename}を前へ移動`} disabled={index === 0} on:click={() => playNext.move(element.id, -1, queuedIds)}><span class="i-material-symbols-arrow-upward-rounded" aria-hidden="true" /></button>
                <button type="button" aria-label={`${element.gamename}を後へ移動`} disabled={index === queued.length - 1} on:click={() => playNext.move(element.id, 1, queuedIds)}><span class="i-material-symbols-arrow-downward-rounded" aria-hidden="true" /></button>
                <button type="button" aria-label={`${element.gamename}をリストから外す`} on:click={() => playNext.remove(element.id)}><span class="i-material-symbols-close-rounded" aria-hidden="true" /></button>
              </div>
            </li>
          {/each}
        </ol>
      {/if}
      <p class="session-storage-note">この端末に保存されます。起動してもリストに残ります。</p>
      {#if featured}
        <button type="button" class="session-resume" on:click={() => selectedId = featured?.id ?? null}><span class="i-material-symbols-history-rounded" aria-hidden="true" />再開作品を選ぶ</button>
      {/if}
    </div>
  </details>

  <section class="session-collection" aria-label="作品を探す" bind:this={catalogue}>
    <header class="session-heading"><div><h1 id="session-collection-heading" tabindex="-1">コレクション</h1><p>{collection.length} 作品から、今日遊ぶ一作を。</p></div>
      {#if isDemoBuild}<details class="session-demo"><summary>フォルダ紐づけを試す</summary><DemoMatchingTrial /></details>{/if}
    </header>
    <div class="session-search"><Search compact bind:query={$query} bind:order={$currentSortOrder} playStatusAttributes={$currentAttributes.filter(attribute => PLAY_STATUS_KEYS.includes(attribute.key))} otherAttributes={$currentAttributes.filter(attribute => !PLAY_STATUS_KEYS.includes(attribute.key))} on:toggleAttributeEnabled={(event) => toggleAttribute(event.detail.key)} /></div>
    <div class="session-browse-modes" role="group" aria-label="作品の表示範囲">
      <button type="button" aria-pressed={mode === "all"} on:click={() => mode = "all"}>すべて <span>{elements.length}</span></button>
      <button type="button" aria-pressed={mode === "recent"} on:click={() => mode = "recent"}>最近遊んだ <span>{recent.length}</span></button>
      <button type="button" aria-pressed={mode === "next"} on:click={() => mode = "next"}>次に遊ぶ <span>{shownQueue.length}</span></button>
    </div>
    {#if $query || $currentAttributes.some(attribute => attribute.enabled)}<button type="button" class="session-clear" on:click={clearFilters}>検索・絞り込みを解除</button>{/if}
    {#if loading}
      <div class="session-loading" role="status">作品を読み込んでいます…<div class="session-loading-art" /></div>
    {:else if error}
      <div class="session-empty"><h2>作品を読み込めませんでした</h2><p>{error}</p><button type="button" on:click={() => dispatch("retry")}>再読み込み</button></div>
    {:else if collection.length === 0}
      <div class="session-empty"><h2>最初の作品を登録しましょう</h2><p>上部の「ゲーム追加」、または実行ファイルのドラッグ＆ドロップで登録できます。</p></div>
    {:else if visible.length === 0}
      <div class="session-empty"><h2>{mode === "next" && queued.length === 0 ? "次に遊ぶ作品を選びましょう" : mode === "recent" && !$query && !$currentAttributes.some(attribute => attribute.enabled) ? "最近のプレイ履歴はまだありません" : "条件に合う作品がありません"}</h2><p>「すべて」で作品を探すか、検索・絞り込みを変更してください。</p><button type="button" on:click={() => { mode = "all"; clearFilters(); }}>すべての作品を見る</button></div>
    {:else}
      <div class="session-posters">
        {#each pageElements as element (element.id)}
          <article class="session-poster" class:selected={selected?.id === element.id}>
            <button type="button" class="session-poster-art" aria-label={`${element.gamename}の操作を表示`} aria-pressed={selected?.id === element.id} on:click={() => selectedId = element.id}><img src={cover(element)} alt="" loading="lazy" on:error={fallback} />{#if selected?.id === element.id}<span class="session-selected-label">選択中</span>{/if}</button>
            <p class="session-poster-brand">{element.brandname}</p>
            <h2><a href={workPath(element.id, element.gamename)} use:link>{element.gamename}</a></h2>
            <p class="session-poster-record">{formatPlayTime(element.totalPlayTimeSeconds)}<span>{element.lastPlayAt ? formatLastPlayed(element.lastPlayAt) : "未プレイ"}</span></p>
            <div class="session-poster-actions">
              <button type="button" aria-label={`${element.gamename}を次に遊ぶ${$playNext.includes(element.id) ? "から外す" : "に追加"}`} aria-pressed={$playNext.includes(element.id)} on:click={() => playNext.toggle(element.id)}><span class={$playNext.includes(element.id) ? "i-material-symbols-check-rounded" : "i-material-symbols-add-rounded"} aria-hidden="true" />{$playNext.includes(element.id) ? "追加済み" : "次に遊ぶ"}</button>
              <button type="button" class="session-direct-play" aria-label={`${element.gamename}を起動`} disabled={startingIds.has(element.id) || !(element.exePath || element.lnkPath)} on:click={() => dispatch("play", { id: element.id })}><span class="i-material-symbols-play-arrow-rounded" aria-hidden="true" /></button>
            </div>
          </article>
        {/each}
      </div>
      <nav class="session-pagination" aria-label="作品一覧のページ"><button type="button" disabled={currentPage === 0} on:click={() => void changePage(currentPage - 1)}>前のページ</button><span>{currentPage + 1} / {pages}</span><button type="button" disabled={currentPage === pages - 1} on:click={() => void changePage(currentPage + 1)}>次のページ</button></nav>
    {/if}
  </section>

  <section class="session-player" aria-label="選択した作品の操作">
    {#if selected && !loading && !error}
      {#key selected.id}
        <img src={cover(selected)} alt="" on:error={fallback} />
        <div class="session-player-copy"><h2><a href={workPath(selected.id, selected.gamename)} use:link>{selected.gamename}</a></h2><p>{selected.brandname} <span>累計 {formatPlayTime(selected.totalPlayTimeSeconds)}</span></p>{#if !(selected.exePath || selected.lnkPath)}<p>詳細画面で実行ファイルを登録してください。</p>{/if}</div>
        <div class="session-player-actions"><a href={workPath(selected.id, selected.gamename)} use:link>詳細を開く</a><button type="button" class="session-primary-play" disabled={startingIds.has(selected.id) || !(selected.exePath || selected.lnkPath)} on:click={() => selected && dispatch("play", { id: selected.id })}><span class="i-material-symbols-play-arrow-rounded" aria-hidden="true" />{startingIds.has(selected.id) ? "起動中…" : "プレイする"}</button></div>
      {/key}
    {:else}<p>作品を選ぶと、ここから起動できます。</p>{/if}
  </section>
</div>
