<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { screenshotPreview } from "@/lib/screenshotPreview";
    import type { Screenshot } from "@/lib/types";

    export let screenshots: Screenshot[];
    export let currentIndex: number;
    export let visible: boolean;
    const dispatch = createEventDispatcher<{ select: number }>();

    const tileWidth = 112;
    const gap = 8;
    const step = tileWidth + gap;
    const overscan = 3;
    let viewport: HTMLDivElement;
    let width = 0;
    let offset = 0;
    let drag: { id: number; start: number; left: number } | null = null;
    let dragged = false;

    function revealSelection(index: number, viewportWidth: number) {
        if (!viewport || !viewportWidth) return;
        const left = index * step;
        const right = left + tileWidth;
        if (left < viewport.scrollLeft) viewport.scrollLeft = left;
        else if (right > viewport.scrollLeft + viewportWidth) {
            viewport.scrollLeft = right - viewportWidth;
        }
        offset = viewport.scrollLeft;
    }

    $: if (visible) revealSelection(currentIndex, width);
    $: first = Math.max(0, Math.floor(offset / step) - overscan);
    $: last = Math.ceil((offset + width) / step) + overscan;
    $: items = visible && width ? screenshots.slice(first, last) : [];

    function wheel(event: WheelEvent) {
        if (event.ctrlKey || event.defaultPrevented || event.deltaX || !event.deltaY) return;
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1;
        viewport.scrollLeft += event.deltaY * unit;
    }

    function startDrag(event: PointerEvent) {
        dragged = false;
        if (event.button !== 0 || event.pointerType !== "mouse") return;
        drag = { id: event.pointerId, start: event.clientX, left: viewport.scrollLeft };
    }

    function moveDrag(event: PointerEvent) {
        if (!drag || drag.id !== event.pointerId) return;
        if (!(event.buttons & 1)) {
            drag = null;
            return;
        }
        const delta = event.clientX - drag.start;
        if (!dragged && Math.abs(delta) <= 4) return;
        if (!dragged) viewport.setPointerCapture(event.pointerId);
        dragged = true;
        viewport.scrollLeft = drag.left - delta;
    }
</script>

<div
    class="screenshot-filmstrip mx-auto max-w-[min(92vw,1200px)] overflow-hidden rounded-xl bg-black/55 p-2 shadow-2xl ring-1 ring-white/10 backdrop-blur transition-all duration-200 cursor-grab active:cursor-grabbing"
    class:translate-y-0={visible}
    class:opacity-100={visible}
    class:translate-y-28={!visible}
    class:opacity-0={!visible}
>
    <div class="viewport" bind:this={viewport} bind:clientWidth={width}
        on:scroll={() => offset = viewport.scrollLeft}
        on:wheel|nonpassive={wheel}
        on:pointerdown={startDrag} on:pointermove={moveDrag}
        on:pointerup={() => drag = null} on:pointercancel={() => drag = null}
        role="presentation"
    >
        <div class="track" style:width={screenshots.length * step - gap + "px"}>
            {#each items as shot, localIndex (shot.id)}
                {@const index = first + localIndex}
                <button
                    type="button"
                    class="absolute h-16 overflow-hidden rounded border bg-bg-secondary transition-opacity {index === currentIndex ? 'border-white opacity-100' : 'border-white/20 opacity-60 hover:opacity-100'}"
                    style:left={index * step + "px"} style:width={tileWidth + "px"}
                    aria-label={`${index + 1}枚目を表示`}
                    aria-current={index === currentIndex ? "true" : undefined}
                    on:click|stopPropagation={(event) => {
                        if (!dragged || event.detail === 0) dispatch("select", index);
                    }}
                >
                    <img use:screenshotPreview={shot} alt="" draggable="false"
                        class="h-full w-full object-cover" decoding="async" />
                </button>
            {/each}
        </div>
    </div>
</div>

<style>
    .viewport { overflow-x: auto; scrollbar-width: none; overscroll-behavior-x: contain; user-select: none; }
    .track { position: relative; height: 4rem; }
    :global(html[data-theme="light"]) .screenshot-filmstrip {
        color: rgb(var(--color-text-primary));
        background: rgba(var(--color-bg-secondary), .94);
        box-shadow: 0 4px 20px #10234426, 0 0 0 1px var(--color-border-primary);
    }
    :global(html[data-theme="light"]) .screenshot-filmstrip button { border-color: var(--color-border-primary); }
    :global(html[data-theme="light"]) .screenshot-filmstrip button[aria-current] { border-color: var(--highlight); box-shadow: 0 0 0 1px var(--highlight); }
</style>
