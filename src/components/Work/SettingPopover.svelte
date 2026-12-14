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
  .done { width: 72px; background: rgb(var(--color-text-primary)); color: rgb(var(--color-bg-primary)); }
  .done:enabled:hover { background: rgb(var(--color-text-primary)); opacity: .85; }
</style>
