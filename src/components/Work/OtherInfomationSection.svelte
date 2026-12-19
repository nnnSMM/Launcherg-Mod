<script lang="ts">
  import { showErrorToast, showInfoToast } from "@/lib/toast";

  export let label: string;
  export let value: string | number | undefined | null;
  export let placeholder = "未設定";

  $: text = String(value ?? "");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      showInfoToast(`${label}をコピーしました`);
    } catch {
      showErrorToast("コピーできませんでした。値を選択してコピーしてください。");
    }
  };
</script>

<div class="metadata-row">
  <span class="label">{label}</span>
  <span class="value" class:missing={!text}>{text || placeholder}</span>
  {#if text}
    <button type="button" aria-label={`${label}をコピー`} title={`${label}をコピー`} on:click={copy}>
      <span aria-hidden="true" class="i-material-symbols-content-copy-outline-rounded w-4 h-4"></span>
    </button>
  {/if}
</div>

<style>
  .metadata-row {
    display: grid;
    grid-template-columns: 9.5rem minmax(0, 1fr) 34px;
    align-items: center;
    gap: 12px;
    min-height: 49px;
    padding-block: 7px;
    border-top: 1px solid var(--color-border-primary);
    color: rgb(var(--color-text-secondary));
    font-size: 13px;
  }
  .metadata-row:last-child { padding-bottom: 0; }
  .label, .missing, button { color: rgb(var(--color-text-tertiary)); }
  .value { user-select: text; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  button { display: grid; place-items: center; width: 34px; height: 34px; background: transparent; }
  button:is(:hover, :focus-visible) {
    background: rgb(var(--color-bg-tertiary));
    color: rgb(var(--color-text-primary));
  }
  @media (max-width: 560px) {
    .metadata-row { grid-template-columns: minmax(0, 1fr) 34px; row-gap: 2px; padding-block: 11px; }
    .label { font-size: 12px; }
    .value { grid-column: 1; }
    button { grid-column: 2; grid-row: 1 / 3; }
  }
</style>
