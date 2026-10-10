<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { derived, type Readable } from "svelte/store";
  import type { CollectionElement } from "@/lib/types";
  import GameCard from "@/components/UI/GameCard.svelte";
  import { startingGameIds } from "@/store/startProcessMap";
  import { calculateIndexCatalogue } from "./indexCatalogue";

  export let elements: Readable<CollectionElement[]>;
  export let setVirtualHeight: (height: number) => void;
  export let contentsWidth: Readable<number>;
  export let contentsScrollY: Readable<number>;
  export let containerHeight: Readable<number>;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  const catalogue = derived([elements, contentsWidth, contentsScrollY, containerHeight], ([$elements, width, scroll, height]) => {
    const plan = calculateIndexCatalogue($elements.length, width, scroll, height);
    setVirtualHeight(plan.totalHeight);
    return plan;
  });
</script>

<div class="index-catalogue">
  {#each $catalogue.cells as cell ($elements[cell.index].id)}
    <div class="absolute" style="left: {cell.left}px; top: {cell.top}px; width: {cell.width}px; height: {cell.height}px;">
      <GameCard collectionElement={$elements[cell.index]} isLaunching={$startingGameIds.has($elements[cell.index].id)} on:play={(event) => dispatch("play", event.detail)} />
    </div>
  {/each}
</div>
