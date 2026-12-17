<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { appUpdate } from "@/store/update";

  $: installing = $appUpdate.status === "installing";
  $: installed = $appUpdate.status === "installed";
  $: percent = typeof $appUpdate.installProgress === "number" ? Math.round($appUpdate.installProgress * 100) : null;
  $: label = installed ? "更新が完了しました" : installing ? "アップデート中" : "更新があります";
</script>

<!-- Keep the search field still when the background check finishes. -->
<div class="update-slot">
  {#if $appUpdate.update && ($appUpdate.status === "available" || installing || installed)}
    <button
      data-update-badge
      type="button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={$appUpdate.isDialogOpen}
      on:click={() => appUpdate.toggleDialog()}
    >
      {#if installing && percent !== null}
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.25" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" opacity=".25" />
          <circle cx="10" cy="10" r="7.5" pathLength="100" stroke-dasharray="{percent} 100" transform="rotate(-90 10 10)" />
        </svg>
      {:else}
        <LibraryIcon name={installed ? "check" : "update"} />
      {/if}
      <span>{installed ? "完了" : installing ? (percent === null ? "更新中" : `${percent}%`) : "更新"}</span>
    </button>
  {/if}
</div>

<style>
  .update-slot { width: 78px; margin-left: 6px; }
  button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    height: 34px;
    border-radius: 8px;
    background: var(--selection);
    border: 1px solid rgba(var(--color-accent-accent), .22);
    color: var(--highlight);
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    transition: color 120ms ease, background-color 120ms ease, border-color 120ms ease;
  }
  button:hover { border-color: rgba(var(--color-accent-accent), .55); background: color-mix(in srgb, var(--selection), var(--highlight) 9%); }
  button:active, button[aria-expanded="true"] { background: var(--action); color: white; border-color: transparent; }
  @media (max-width: 1050px) {
    button { height: 32px; }
  }
  @media (max-width: 380px) {
    .update-slot { width: 32px; margin-left: 2px; }
    span { display: none; }
  }
</style>
