<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { createEventDispatcher } from "svelte";

  const dispatcher = createEventDispatcher<{
    close: {};
    startAuto: {};
    startManual: {};
  }>();

  const start = (method: "startAuto" | "startManual") => {
    dispatcher("close");
    dispatcher(method);
  };
</script>

<div class="import-methods">
  <button type="button" on:click={() => start("startAuto")}>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 19H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2.5 3H20a2 2 0 0 1 2 2v2M2 9h9" />
      <circle cx="15.5" cy="15.5" r="4" />
      <path d="m18.5 18.5 3 3" />
    </svg>
    <span>フォルダから自動追加<small>ゲームをまとめて検索して追加</small></span>
    <LibraryIcon name="next" size={16} />
  </button>
  <button type="button" on:click={() => start("startManual")}>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M11 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8l5 5v3M14 3v5h5M14 17h8m-4-4v8" />
    </svg>
    <span>手動で追加<small>起動ファイルと作品IDを指定</small></span>
    <LibraryIcon name="next" size={16} />
  </button>
</div>

<style>
  .import-methods { width: min(274px, 100vw - 20px); padding: 6px; }
  button {
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr) 16px;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 10px;
    border-radius: 7px;
    background: transparent;
    color: rgb(var(--color-text-tertiary));
    text-align: left;
    white-space: normal;
  }
  button:is(:hover, :focus-visible) { background: rgb(var(--color-bg-tertiary)); }
  button:active { background: rgb(var(--color-bg-button)); }
  svg {
    width: 22px;
    height: 22px;
    stroke: rgb(var(--color-text-link));
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
  }
  span { color: rgb(var(--color-text-primary)); font-size: 14px; line-height: 1.45; font-weight: 600; }
  small { display: block; margin-top: 3px; font-size: 12px; font-weight: 400; color: rgb(var(--color-text-tertiary)); }
</style>
