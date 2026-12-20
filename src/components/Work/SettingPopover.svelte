<script lang="ts">
  import OptionButton from "@/components/UI/OptionButton.svelte";
  import { WORK_COLOR, type createWorkColors } from "./workPalette";
  import { createEventDispatcher, getContext, onMount, tick } from "svelte";


  import Button from "@/components/UI/Button.svelte";
  import { commandDiscordWorkSettings, commandSetDiscordWorkMode, type DiscordMode, type DiscordWorkSettings } from "@/lib/command";
  import { getFriendlyErrorMessage } from "@/lib/errors";
  import { commandDmmShortcut } from "@/lib/command";
  import { open } from "@tauri-apps/plugin-dialog";

  export let canOpenFolder = true;
  export let gameId: number;

  let discord: DiscordWorkSettings | undefined;
  const modeLabels: Record<DiscordMode, string> = { auto: "自動", anonymous: "匿名", off: "送信なし" };
  let saving = false;
  let disposed = false;
  let errorMessage = "";
  const isPublicDemo = __PUBLIC_DEMO_BUILD__;

  let dmmSaved: boolean | null = null;
  let dmmOpen = false;
  let dmmBusy = false;
  let dmmMessage = "";
  let dmmNavigation: HTMLButtonElement;

  async function toggleDmm() {
    dmmOpen = !dmmOpen;
    await tick();
    dmmNavigation?.focus();
  }

  async function updateDmm(manual: boolean) {
    if (dmmBusy) return;
    dmmBusy = true;
    dmmMessage = "";
    try {
      const file = manual ? await open({
        title: "この作品のDMM公式ショートカットを選択",
        filters: [{ name: "インターネット ショートカット", extensions: ["url"] }],
        multiple: false,
      }) : null;
      if (disposed || (manual && !file)) return;
      const path = typeof file === "string" ? file : file?.path;
      if (manual && !path) return;
      const saved = await commandDmmShortcut(gameId, path ? { select: path } : "search");
      if (saved) {
        dmmSaved = true;
        dmmMessage = "起動URLを保存しました。";
      } else if (saved === null) {
        dmmSaved = false;
        dmmMessage = "DMMのインストール情報と登録先を確認してください。";
      } else {
        dmmMessage = manual
          ? "この作品の公式ショートカットと確認できませんでした。"
          : "デスクトップとスタートメニューで特定できませんでした。手動で指定してください。";
      }
    } catch {
      dmmMessage = "ショートカットを更新できませんでした。もう一度お試しください。";
    } finally {
      dmmBusy = false;
    }
  }

  async function loadDiscord() {
    try {
      const view = await commandDiscordWorkSettings(gameId);
      if (!disposed) discord = view;
    } catch {
      if (!disposed) errorMessage = "作品の共有設定を読み込めませんでした。メニューを開き直してください。";
    }
  }

  async function saveDiscord(mode: DiscordMode) {
    if (!discord || saving || (mode === discord.mode && !discord.failedMode)) return;
    saving = true;
    errorMessage = "";
    try { await commandSetDiscordWorkMode(discord.token, mode); }
    catch (error) {
      if (!disposed) errorMessage = getFriendlyErrorMessage(error, "作品の共有設定を保存できませんでした");
    }
    if (!disposed) await loadDiscord();
    saving = false;
  }

  onMount(() => {
    if (!isPublicDemo) {
      void loadDiscord();
      if (canOpenFolder) {
        void commandDmmShortcut(gameId, "status").then(saved => {
          if (!disposed) dmmSaved = saved;
        }).catch(() => { /* Keep unrelated actions available. */ });
      }
    }
    return () => { disposed = true; };
  });

  const dispatcher = createEventDispatcher<{
    selectChange: {};
    selectDelete: {};
    selectOpen: {};
    selectOtherInfomation: {};
    selectShortcut: {};
    close: {};
  }>();

  const colors = getContext<ReturnType<typeof createWorkColors> | undefined>(WORK_COLOR);
  const custom = colors?.custom;
  const palette = colors?.palette;
  const cover = colors?.cover;
  let picking: HTMLImageElement | null = null;
  let picker: HTMLDialogElement;
  let lens: HTMLCanvasElement;
  let point = { x: 0, y: 0 };
  let picked: string | null = null;
  let unreadable = false;

  let art: HTMLButtonElement;
  let zoom = 1;
  // 表示枠を1とする移動量。ウィンドウのサイズ変更でも同じ範囲を保つ。
  let left = 0;
  let top = 0;
  let drag: { id: number; x: number; y: number; left: number; top: number } | null = null;
  let dragged = false;

  function pan(x: number, y: number) {
    left = Math.min(zoom - 1, Math.max(0, x));
    top = Math.min(zoom - 1, Math.max(0, y));
  }

  function zoomTo(image: HTMLImageElement, next: number, wheel?: WheelEvent) {
    const rect = art.getBoundingClientRect();
    const x = wheel ? (wheel.clientX - rect.left) / rect.width : (point.x + .5) / image.naturalWidth * zoom - left;
    const y = wheel ? (wheel.clientY - rect.top) / rect.height : (point.y + .5) / image.naturalHeight * zoom - top;
    const previous = zoom;
    zoom = Math.min(8, Math.max(1, next));
    pan((x + left) * zoom / previous - x, (y + top) * zoom / previous - y);
    if (wheel) sample(image, (x + left) / zoom * image.naturalWidth, (y + top) / zoom * image.naturalHeight);
    else art.focus({ preventScroll: true });
  }

  function startPan(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    dragged = false;
    art.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top };
  }

  function move(event: PointerEvent, image: HTMLImageElement) {
    if (!drag) return locate(event, image);
    if (event.pointerId !== drag.id) return;
    const dx = drag.x - event.clientX;
    const dy = drag.y - event.clientY;
    if (!dragged && Math.hypot(dx, dy) < 3) return;
    dragged = true;
    const rect = art.getBoundingClientRect();
    pan(drag.left + dx / rect.width, drag.top + dy / rect.height);
    locate(event, image);
  }

  async function openPicker(image: HTMLImageElement) {
    unreadable = false;
    zoom = 1;
    pan(0, 0);
    drag = null;
    dragged = false;
    picking = image;
    await tick();
    if (!picker || image !== $cover) return;
    picker.showModal();
    sample(image, image.naturalWidth / 2, image.naturalHeight / 2);
  }

  function sample(image: HTMLImageElement, x: number, y: number) {
    const { naturalWidth: width, naturalHeight: height } = image;
    point = {
      x: Math.min(width - 1, Math.max(0, Math.floor(x))),
      y: Math.min(height - 1, Math.max(0, Math.floor(y))),
    };
    // 拡大鏡だけを更新し、縮小表示の補間色ではなく原寸の中央画素を読む。
    try {
      const ctx = lens.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.clearRect(0, 0, 11, 11);
      ctx.drawImage(image, 5 - point.x, 5 - point.y);
      const [r, g, b, alpha] = ctx.getImageData(5, 5, 1, 1).data;
      picked = alpha ? "#" + [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("").toUpperCase() : null;
    } catch {
      unreadable = true;
      picker.close();
    }
  }

  function locate(event: MouseEvent, image: HTMLImageElement) {
    const rect = art.getBoundingClientRect();
    const inside = (v: number) => Math.min(1, Math.max(0, v));
    if (rect.width && rect.height) sample(image,
      (inside((event.clientX - rect.left) / rect.width) + left) / zoom * image.naturalWidth,
      (inside((event.clientY - rect.top) / rect.height) + top) / zoom * image.naturalHeight,
    );
  }

  function nudge(event: KeyboardEvent, image: HTMLImageElement) {
    if (["+", "=", "-", "0"].includes(event.key)) {
      event.preventDefault();
      zoomTo(image, event.key === "0" ? 1 : zoom * (event.key === "-" ? .8 : 1.25));
      return;
    }
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    if (!dx && !dy) return;
    event.preventDefault();
    sample(image, point.x + dx, point.y + dy);
    const x = (point.x + .5) / image.naturalWidth * zoom;
    const y = (point.y + .5) / image.naturalHeight * zoom;
    pan(Math.max(x - .98, Math.min(left, x - .02)), Math.max(y - .98, Math.min(top, y - .02)));
  }

  function attachCover(node: HTMLButtonElement, image: HTMLImageElement) {
    image.draggable = false;
    image.alt = "";
    node.prepend(image);
    return { destroy: () => image.remove() };
  }
  const presets = [
    ["ローズ", "#E44970"], ["コーラル", "#F07158"], ["アンバー", "#ECA328"],
    ["リーフ", "#7AA83F"], ["ミント", "#26AD82"], ["ターコイズ", "#139BAD"],
    ["スカイ", "#309BE5"], ["ブルー", "#4873EA"], ["インディゴ", "#7063DB"],
    ["バイオレット", "#A160D4"], ["ピンク", "#D657A3"], ["スレート", "#788597"],
  ];
  let sharing = false;
  let discordNavigation: HTMLButtonElement;

  async function toggleSharing() {
    sharing = !sharing;
    await tick();
    discordNavigation?.focus();
  }

  let editing = false;
  let failed = false;
  let navigation: HTMLButtonElement;
  $: sampled = $palette?.action.split(", ").map(v => Number(v).toString(16).padStart(2, "0")).join("");
  $: swatch = $custom || ($palette ? "rgb(" + $palette.action + ")" : "rgb(var(--color-accent-primary))");

  async function toggleEditor() {
    editing = !editing;
    failed = false;
    await tick();
    navigation?.focus();
  }

  function choose(hex: string | null) {
    failed = !colors?.save(hex);
  }
</script>

{#if editing && colors}
  <div class="editor" role="group" aria-label="テーマカラー">
    <header>
      <button type="button" bind:this={navigation} on:click={toggleEditor} aria-label="その他の操作に戻る">
        <span class="i-material-symbols-chevron-left-rounded text-lg"></span>
      </button>
      <strong>テーマカラー</strong>
      <button type="button" class="reset" disabled={!$custom} on:click={() => choose(null)}>
        {$custom ? "自動に戻す" : "自動 · 表紙から"}
      </button>
    </header>
    <div class="swatches">
      {#each presets as [name, hex]}
        <button type="button" title={name} aria-label={name} aria-pressed={$custom === hex}
          on:click={() => choose(hex)}>
          <span class="dot" style:background={hex}>
            {#if $custom === hex}<span class="i-material-symbols-check-rounded"></span>{/if}
          </span>
        </button>
      {/each}
    </div>
    {#if $cover}
      {@const image = $cover}
      <button type="button" class="dropper" on:click={() => openPicker(image)}>
        <span class="i-material-symbols-colorize-outline-rounded"></span>表紙から色を選ぶ
      </button>
      {#if unreadable}<p role="alert">この表紙から色を読み取れませんでした。</p>{/if}
      {#if picking === image}
        <dialog class="picker" aria-label="表紙から色を選ぶ" bind:this={picker}
          style:--art-width={64 * image.naturalWidth / image.naturalHeight + "vh"}
          on:close={() => (picking = null)} on:keydown|stopPropagation>
          <div class="picker-title">表紙から色を選ぶ<span class="hint">ホイールで拡大・縮小 · {zoom > 1 ? "ドラッグで移動" : "矢印キーで微調整"} · クリックで決定</span></div>
          <button type="button" class="art" bind:this={art} use:attachCover={image}
            class:panning={zoom > 1 && drag && dragged} class:magnified={zoom > 1}
            style:--transform={`translate(${-left * 100}%, ${-top * 100}%) scale(${zoom})`}
            aria-label="矢印キーで位置を調整し、Enterで色を選択"
            on:wheel|preventDefault={e => e.deltaY && !drag && zoomTo(image, zoom * (e.deltaY < 0 ? 1.25 : .8), e)}
            on:pointerdown={startPan} on:pointermove={e => move(e, image)}
            on:lostpointercapture={() => (drag = null)}
            on:keydown={e => nudge(e, image)}
            on:click={e => {
              if (e.detail && dragged) return;
              if (e.detail) locate(e, image);
              if (picked && !unreadable) {
                choose(picked);
                picker.close();
              }
            }}>
            <span class="target" style:left={((point.x + .5) / image.naturalWidth * zoom - left) * 100 + "%"}
              style:top={((point.y + .5) / image.naturalHeight * zoom - top) * 100 + "%"}></span>
          </button>
          <div class="readout">
            <span class="lens"><canvas bind:this={lens} width="11" height="11"></canvas></span>
            <span class="dot" style:background={picked || "transparent"}></span>
            <output>{picked || "透明"}</output>
            <div class="zoom">
              <button type="button" aria-label="縮小" title="縮小（−）" disabled={zoom <= 1} on:click={() => zoomTo(image, zoom * .8)}>−</button>
              <button type="button" aria-label="全体を表示" title="全体を表示（0）" on:click={() => zoomTo(image, 1)}>{Math.round(zoom * 100)}%</button>
              <button type="button" aria-label="拡大" title="拡大（＋）" disabled={zoom >= 8} on:click={() => zoomTo(image, zoom * 1.25)}>＋</button>
            </div>
            <button type="button" on:click={() => picker.close()}>キャンセル</button>
          </div>
        </dialog>
      {/if}
    {/if}
    <footer>
      <label>
        <span class="dot" style:background={swatch}></span>
        {$custom || "色を選ぶ"}
        <input type="color" aria-label="好きな色を選ぶ" value={$custom || (sampled ? "#" + sampled : "#4873EA")}
          on:input={event => choose(event.currentTarget.value.toUpperCase())} />
      </label>
      <button type="button" class="done" on:click={() => dispatcher("close")}>完了</button>
    </footer>
    {#if failed}<p role="alert">色を保存できませんでした。</p>{/if}
  </div>
{:else if dmmOpen}
  <div class="sharing" role="group" aria-label="DMM公式ショートカット">
    <header>
      <button type="button" bind:this={dmmNavigation} on:click={toggleDmm} aria-label="その他の操作に戻る">
        <span class="i-material-symbols-chevron-left-rounded text-lg"></span>
      </button>
      <strong>DMM公式ショートカット</strong>
    </header>
    <p>起動URLは{dmmSaved ? "保存済み" : "未保存"}です。</p>
    {#if !dmmSaved}
      <p>起動には公式ショートカットが必要です。DMM GAMES PLAYERの「マイゲーム」で作品の「︙」→「ショートカット作成」を選び、ここで「再検索」を押してください。</p>
    {/if}
    <fieldset disabled={dmmBusy} aria-busy={dmmBusy}>
      <OptionButton text="再検索" icon="i-material-symbols-search-rounded" on:click={() => void updateDmm(false)} />
      <OptionButton text="手動で指定" icon="i-material-symbols-folder-open-outline-rounded" on:click={() => void updateDmm(true)} />
    </fieldset>
    <p role="status">{dmmBusy ? "確認中…" : dmmMessage || (dmmSaved ? "DMM GAMES PLAYERで作成した .url を使用します。" : "見つからない場合は「手動で指定」で .url を選んでください。")}</p>
  </div>
{:else if sharing}
  <div class="sharing" role="group" aria-label="Discord連携">
    <header>
      <button type="button" bind:this={discordNavigation} on:click={toggleSharing} aria-label="その他の操作に戻る">
        <span class="i-material-symbols-chevron-left-rounded text-lg"></span>
      </button>
      <strong>Discord連携</strong>
    </header>
    <div class="space-y-1">
      <fieldset aria-busy={saving} disabled={!discord || saving} aria-label="このゲームの共有方法">
        <OptionButton text="作品名と表紙を共有" showIcon selected={discord?.mode === "auto"} on:click={() => void saveDiscord("auto")} />
        <OptionButton text="匿名で共有" showIcon selected={discord?.mode === "anonymous"} on:click={() => void saveDiscord("anonymous")} />
        <OptionButton text="送信しない" showIcon selected={discord?.mode === "off"} on:click={() => void saveDiscord("off")} />
      </fieldset>
      {#if discord && !discord.enabled}
        <p class="text-body2">画面上部のDiscordアイコンから連携をオンにすると反映されます。</p>
      {:else if discord?.mode === "auto" && !discord.canShare}
        <p class="text-body2">この作品名はDiscordに表示できません。</p>
      {:else if discord?.mode === "anonymous"}
        <p class="text-body2">「ゲームをプレイ中」とだけ表示します。</p>
      {/if}
      {#if discord?.failedMode}
        <p role="status" class="text-body2">設定の保存に失敗したため送信は停止しています。</p>
        <Button text="保存を再試行" disabled={saving} on:click={() => { if (discord?.failedMode) void saveDiscord(discord.failedMode); }} />
      {/if}
      {#if errorMessage}<p role="alert" class="text-body2">{errorMessage}</p>{/if}
    </div>
  </div>
{:else}
<div class="p-1.5" class:compact={!isPublicDemo} role="group" aria-label="その他の操作">
  <OptionButton
    text="ショートカットに設定"
    icon="i-material-symbols-keyboard-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectShortcut");
    }}
  />
  {#if canOpenFolder}
    <OptionButton
      text="ゲームのフォルダーを開く"
      icon="i-material-symbols-folder-open-outline-rounded"
      on:click={() => {
        dispatcher("close");
        dispatcher("selectOpen");
      }}
    />
  {/if}
  <OptionButton
    text="ゲーム・起動先を変更"
    icon="i-material-symbols-edit-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectChange");
    }}
  />
  {#if dmmSaved != null}
    <button type="button" class="color-row" bind:this={dmmNavigation} on:click={toggleDmm}>
      <span class="i-material-symbols-link-rounded text-lg"></span>
      DMM公式ショートカット
      <small>{dmmSaved ? "保存済み" : "未保存"}</small>
      <span class="i-material-symbols-chevron-right-rounded"></span>
    </button>
  {/if}
  {#if colors}
    <button type="button" class="color-row" bind:this={navigation} on:click={toggleEditor}>
      <span class="dot" style:background={swatch}></span>
      テーマカラー
      <small>{$custom || "自動"}</small>
      <span class="i-material-symbols-chevron-right-rounded"></span>
    </button>
  {/if}
  {#if !isPublicDemo}
    <button type="button" class="color-row" bind:this={discordNavigation} on:click={toggleSharing}>
      <span class="i-material-symbols-share-outline text-lg"></span>
      Discord連携
      <small>{discord?.failedMode ? "保存失敗" : !discord ? "" : !discord.enabled ? "オフ" : modeLabels[discord.mode]}</small>
      <span class="i-material-symbols-chevron-right-rounded"></span>
    </button>
  {/if}
  <OptionButton
    text="その他の情報"
    icon="i-material-symbols-info-outline-rounded"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectOtherInfomation");
    }}
  />
  <OptionButton
    text="ライブラリから削除"
    icon="i-material-symbols-delete-outline-rounded"
    withBorderTop
    destructive
    on:click={() => {
      dispatcher("close");
      dispatcher("selectDelete");
    }}
  />
</div>
{/if}

<style>
  .sharing { width: min(260px, calc(100vw - 18px)); padding: 6px 10px 12px; overflow-wrap: anywhere; }
  .sharing fieldset { min-width: 0; border: 0; padding: 0; margin: 0; }
  .sharing p { padding: 0 8px; color: rgb(var(--color-text-secondary)); }
  .sharing, .editor, .color-row { color: rgb(var(--color-text-primary)); font-size: 13px; }
  .editor { width: 260px; padding: 8px 10px 12px; }
  header, footer, button, label, .dot { display: flex; align-items: center; }
  button, label { border-radius: 7px; min-height: 32px; justify-content: center; cursor: pointer; }
  button { background: transparent; border: 0; padding: 0; font: inherit; }
  header strong { margin-left: 4px; font-size: 14px; }
  button:enabled:hover, label:hover { background: rgb(var(--color-bg-tertiary)); }
  button:focus-visible, label:focus-within { outline: 2px solid rgb(var(--color-text-link)); }
  .color-row { width: 100%; min-height: 36px; gap: 10px; padding: 7px 10px; }
  @media (pointer: fine), (pointer: none) {
    .compact > :global(button) { min-height: 30px; padding-block: 4px; }
  }
  small, .reset { margin-left: auto; font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .reset { padding: 0 8px; }
  .reset:enabled { color: rgb(var(--color-text-link)); }
  .reset:disabled { cursor: default; }
  header button { min-width: 32px; }
  .swatches { display: grid; grid-template-columns: repeat(6, 1fr); margin: 10px 0 14px; row-gap: 4px; }
  .swatches button { height: 38px; }
  .dot { width: 16px; height: 16px; border-radius: 50%; box-shadow: inset 0 0 0 1px #80808060; }
  .swatches .dot { width: 26px; height: 26px; justify-content: center; color: white; font-size: 18px; }
  [aria-pressed="true"] .dot { outline: 2px solid rgb(var(--color-text-primary)); outline-offset: 2px; }
  footer { gap: 10px; padding: 12px 5px 0; border-top: 1px solid var(--color-border-primary); }
  label { position: relative; flex: 1; gap: 9px; border: 1px solid var(--color-border-primary); font-variant-numeric: tabular-nums; }
  input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
  .dropper { width: calc(100% - 10px); margin: 0 5px 10px; gap: 7px; background: rgb(var(--color-bg-secondary)); }
  .dropper span { font-size: 16px; }
  .picker { margin: auto; padding: 0; border: 1px solid var(--color-border-primary); border-radius: 14px; color: inherit; background: rgb(var(--color-bg-primary)); width: clamp(min(520px, 90vw), var(--art-width), min(840px, 90vw)); }
  .picker::backdrop { background: rgb(0 0 0 / .55); }
  .picker-title { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; font-size: 15px; font-weight: 600; }
  .art { position: relative; margin: auto; width: min(100%, var(--art-width)); min-height: 0; cursor: crosshair; border-radius: 0; overflow: hidden; touch-action: none; }
  .art.panning { cursor: grabbing; }
  .art.magnified :global(img) { image-rendering: pixelated; }
  .art :global(img) { transform-origin: 0 0; transform: var(--transform); display: block; width: 100%; height: auto; user-select: none; }
  .target, .lens::after { position: absolute; pointer-events: none; width: 11px; height: 11px; transform: translate(-50%, -50%); border-radius: 50%; border: 2px solid white; box-shadow: 0 0 0 1px #222, inset 0 0 0 1px #222; }
  .readout { display: flex; align-items: center; gap: 10px; padding: 12px 16px; }
  .lens { position: relative; }
  .lens::after { content: ""; top: 50%; left: 50%; width: 7px; height: 7px; border-radius: 0; border-width: 1px; }
  canvas { display: block; width: 55px; height: 55px; image-rendering: pixelated; border-radius: 7px; }
  output { font: 600 14px monospace; width: 68px; }
  .hint { font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .zoom { display: flex; margin: auto; padding: 2px; border-radius: 9px; background: rgb(var(--color-bg-secondary)); }
  .zoom button { min-width: 32px; font-size: 16px; }
  .zoom button:disabled { opacity: .4; cursor: default; }
  .zoom button:nth-child(2) { width: 56px; font-size: 13px; font-variant-numeric: tabular-nums; }
  .readout > button { margin-left: auto; padding: 0 10px; border: 1px solid var(--color-border-primary); }
  @media (max-width: 510px) { .readout { flex-wrap: wrap; gap: 5px; padding: 8px; } }
  @media (max-width: 700px) { .hint { display: none; } }
  .done { width: 72px; background: rgb(var(--color-text-primary)); color: rgb(var(--color-bg-primary)); }
  .done:enabled:hover { background: rgb(var(--color-text-primary)); opacity: .85; }
</style>
