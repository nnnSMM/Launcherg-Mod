<script lang="ts">
  import { SORT_LABELS, type SortOrder } from "./sort";
  import OptionButton from "@/components/UI/OptionButton.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import { createEventDispatcher } from "svelte";

  export let value: SortOrder;
  const dispatch = createEventDispatcher<{ close: {} }>();
  const fields = [
    { key: "gamename", name: "タイトル", icon: "i-material-symbols-title-rounded" },
    { key: "brandname", name: "ブランド名", icon: "i-material-symbols-sell-outline-rounded" },
    { key: "sellyear", name: "発売年", icon: "i-material-symbols-calendar-month-outline-rounded" },
    { key: "install", name: "インストールした年", icon: "i-material-symbols-download-rounded" },
    { key: "last_play", name: "最後に起動した年", icon: "i-material-symbols-history-rounded" },
    { key: "registered", name: "登録した年", icon: "i-material-symbols-playlist-add-rounded" },
  ] as const;
  const directions = ["asc", "desc"] as const;
  const alphabetical = (key: string) => key === "gamename" || key === "brandname";
  $: current = fields.find(field => value.startsWith(field.key + "-")) ?? fields[0];
  let direction: typeof directions[number];
  $: direction = value.endsWith("-desc") ? "desc" : "asc";

  function choose(order: SortOrder) {
    value = order;
    dispatch("close");
  }
</script>

<div class="sort-menu" role="group" aria-label="並べ替えの基準">
  {#each fields as field (field.key)}
    <OptionButton
      text={field.name}
      icon={field.icon}
      showIcon
      selected={current.key === field.key}
      on:click={() => choose(`${field.key}-${alphabetical(current.key) === alphabetical(field.key)
        ? direction : alphabetical(field.key) ? "asc" : "desc"}`)}
    />
  {/each}
  <div class="direction" role="group" aria-label="並び順">
    {#each directions as order}
      <button
        type="button"
        aria-pressed={direction === order}
        title={SORT_LABELS[`${current.key}-${order}`]}
        on:click={() => choose(`${current.key}-${order}`)}
      >
        <LibraryIcon name={order === "asc" ? "ascending" : "descending"} size={16} />
        {alphabetical(current.key) ? order === "asc" ? "昇順" : "降順" : order === "asc" ? "古い順" : "新しい順"}
      </button>
    {/each}
  </div>
</div>

<style>
  .sort-menu { padding: 6px; width: min(240px, calc(100vw - 20px)); }
  .direction { display: flex; gap: 4px; padding: 9px 2px 2px; margin-top: 6px; border-top: 1px solid var(--color-border-primary); }
  button {
    flex: 1; min-height: 34px; display: flex; align-items: center; justify-content: center; gap: 5px;
    font-size: 13px; border-radius: 6px; color: rgb(var(--color-text-tertiary)); background: transparent;
  }
  button:hover, button[aria-pressed=true] { background: rgb(var(--color-bg-tertiary)); color: rgb(var(--color-text-primary)); }
  button[aria-pressed=true] { font-weight: 650; }
  @media (pointer: coarse) { button { min-height: 44px; } }
</style>
