<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { derived, type Readable } from "svelte/store";
  import type { CollectionElement } from "@/lib/types";
  import GameCard from "@/components/UI/GameCard.svelte";
  import { startingGameIds } from "@/store/startProcessMap";
  import { calculateOrbitList, ORBIT_ROW_HEIGHT } from "./orbitList";

  export let elements: Readable<CollectionElement[]>;
  export let setVirtualHeight: (height: number) => void;
  export let contentsWidth: Readable<number>;
  export let contentsScrollY: Readable<number>;
  export let containerHeight: Readable<number>;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  const rows = derived([elements, contentsScrollY, containerHeight], ([$elements, scroll, height]) => {
    const plan = calculateOrbitList($elements.length, scroll, height);
    setVirtualHeight(plan.totalHeight);
    return plan;
  });
</script>

<div class="orbit-list">
  {#each $rows.indices as index ($elements[index].id)}
    <div class="orbit-list-row absolute" style="top: {index * ORBIT_ROW_HEIGHT}px; width: {$contentsWidth}px; height: {ORBIT_ROW_HEIGHT}px;">
      <GameCard collectionElement={$elements[index]} isLaunching={$startingGameIds.has($elements[index].id)} on:play={(event) => dispatch("play", event.detail)} />
    </div>
  {/each}
</div>
