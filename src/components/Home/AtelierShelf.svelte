<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { derived, type Readable } from "svelte/store";
  import type { CollectionElement } from "@/lib/types";
  import GameCard from "@/components/UI/GameCard.svelte";
  import { startingGameIds } from "@/store/startProcessMap";
  import { calculateAtelierShelf } from "./atelierShelf";

  export let elements: Readable<CollectionElement[]>;
  export let setVirtualHeight: (height: number) => void;
  export let contentsWidth: Readable<number>;
  export let contentsScrollY: Readable<number>;
  export let containerHeight: Readable<number>;
  const dispatch = createEventDispatcher<{ play: { id: number } }>();
  const shelf = derived([elements, contentsWidth, contentsScrollY, containerHeight], ([$elements, width, scroll, height]) => {
    const plan = calculateAtelierShelf($elements.length, width, scroll, height);
    setVirtualHeight(plan.totalHeight);
    return plan;
  });
</script>

<div class="atelier-shelf">
  {#each $shelf.cells as cell ($elements[cell.index].id)}
    {@const element = $elements[cell.index]}
    <div class="absolute" style="left: {cell.left}px; top: {cell.top}px; width: {cell.width}px; height: {cell.height}px;">
      <GameCard collectionElement={element} isLaunching={$startingGameIds.has(element.id)} on:play={(event) => dispatch("play", event.detail)} />
    </div>
  {/each}
</div>
