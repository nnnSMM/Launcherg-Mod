<script lang="ts">
  import OptionButton from "@/components/UI/OptionButton.svelte";
  import { WORK_COLOR, type createWorkColors } from "./workPalette";
  import { createEventDispatcher, getContext, tick } from "svelte";

  export let canOpenFolder = true;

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

  async function openPicker(image: HTMLImageElement) {
    unreadable = false;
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
    const rect = image.getBoundingClientRect();
    if (rect.width && rect.height) sample(image,
      (event.clientX - rect.left) * image.naturalWidth / rect.width,
      (event.clientY - rect.top) * image.naturalHeight / rect.height,
    );
  }

  function nudge(event: KeyboardEvent, image: HTMLImageElement) {
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    if (!dx && !dy) return;
    event.preventDefault();
    sample(image, point.x + dx, point.y + dy);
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
          <div class="picker-title">表紙から色を選ぶ</div>
          <button type="button" class="art" use:attachCover={image}
            aria-label="矢印キーで位置を調整し、Enterで色を選択"
            on:pointermove={e => locate(e, image)}
            on:keydown={e => nudge(e, image)}
            on:click={e => {
              if (e.detail) locate(e, image);
              if (picked && !unreadable) {
                choose(picked);
                picker.close();
              }
            }}>
            <span class="target" style:left={(point.x + .5) / image.naturalWidth * 100 + "%"}
              style:top={(point.y + .5) / image.naturalHeight * 100 + "%"}></span>
          </button>
          <div class="readout">
            <span class="lens"><canvas bind:this={lens} width="11" height="11"></canvas></span>
            <span class="dot" style:background={picked || "transparent"}></span>
            <output>{picked || "透明"}</output>
            <span class="hint">クリックで決定 · 矢印キーで微調整</span>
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
{:else}
<div class="p-1.5" role="group" aria-label="その他の操作">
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
  {#if colors}
    <button type="button" class="color-row" bind:this={navigation} on:click={toggleEditor}>
      <span class="dot" style:background={swatch}></span>
      テーマカラー
      <small>{$custom || "自動"}</small>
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
  .editor, .color-row { color: rgb(var(--color-text-primary)); font-size: 13px; }
  .editor { width: 260px; padding: 8px 10px 12px; }
  header, footer, button, label, .dot { display: flex; align-items: center; }
  button, label { border-radius: 7px; min-height: 32px; justify-content: center; cursor: pointer; }
  button { background: transparent; border: 0; padding: 0; font: inherit; }
  header strong { margin-left: 4px; font-size: 14px; }
  button:enabled:hover, label:hover { background: rgb(var(--color-bg-tertiary)); }
  button:focus-visible, label:focus-within { outline: 2px solid rgb(var(--color-text-link)); }
  .color-row { width: 100%; min-height: 36px; gap: 10px; padding: 7px 10px; }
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
  .picker-title { padding: 14px 18px; font-size: 15px; font-weight: 600; }
  .art { position: relative; margin: auto; width: min(100%, var(--art-width)); min-height: 0; cursor: crosshair; border-radius: 0; overflow: hidden; }
  .art :global(img) { display: block; width: 100%; height: auto; user-select: none; }
  .target, .lens::after { position: absolute; pointer-events: none; width: 11px; height: 11px; transform: translate(-50%, -50%); border-radius: 50%; border: 2px solid white; box-shadow: 0 0 0 1px #222, inset 0 0 0 1px #222; }
  .readout { display: flex; align-items: center; gap: 10px; padding: 12px 16px; }
  .lens { position: relative; }
  .lens::after { content: ""; top: 50%; left: 50%; width: 7px; height: 7px; border-radius: 0; border-width: 1px; }
  canvas { display: block; width: 55px; height: 55px; image-rendering: pixelated; border-radius: 7px; }
  output { font: 600 14px monospace; width: 68px; }
  .hint { font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .readout button { margin-left: auto; padding: 0 10px; border: 1px solid var(--color-border-primary); }
  @media (max-width: 700px) { .hint { display: none; } }
  .done { width: 72px; background: rgb(var(--color-text-primary)); color: rgb(var(--color-bg-primary)); }
  .done:enabled:hover { background: rgb(var(--color-text-primary)); opacity: .85; }
</style>
