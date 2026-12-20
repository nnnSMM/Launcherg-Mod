<script lang="ts">
  import { sharpCover } from "@/lib/sharpCover";
  import { link } from "svelte-spa-router";
  import type { CollectionElement } from "@/lib/types";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import tippy, { type Instance, type Props as TippyOption } from "tippy.js";
  import { formatLastPlayed, formatPlayTime } from "@/lib/utils";
  import { workPath } from "@/lib/routeHelper";

  export let collectionElement: CollectionElement;
  export let objectFit: "contain" | "cover" = "contain";
  export let objectPosition: "center" | "top" = "center";
  export let containerClass = "";

  const imgSrc = convertFileSrc(collectionElement.thumbnail);

  // Prepare content for the tooltip
  const lastPlayed = formatLastPlayed(collectionElement.lastPlayAt);
  const playTime = formatPlayTime(collectionElement.totalPlayTimeSeconds);

  const tooltipContent = `
    <div class="p-2 space-y-1 text-left">
      <div class="text-sm text-text-secondary">${collectionElement.brandname}</div>
      <div class="text-lg text-text-primary font-bold">${collectionElement.gamename}</div>
      ${lastPlayed ? `<div class="text-sm text-text-secondary">最終プレイ: ${lastPlayed}</div>` : ""}
      ${playTime ? `<div class="text-sm text-text-secondary">プレイ時間: ${playTime}</div>` : ""}
    </div>
  `;

  // Tippy.js options
  const tooltipOptions: Partial<TippyOption> = {
    content: tooltipContent,
    allowHTML: true,
    delay: [500, 0], // 500ms to show, 0ms to hide
    placement: "right-start",
    offset: [-20, 15],
    theme: "image-bg",
    arrow: false,
    onShow(instance: Instance) {
      const box = instance.popper.querySelector(".tippy-box");
      if (box instanceof HTMLElement) {
        box.style.setProperty("--tooltip-bg-image", `url("${imgSrc}")`);
        if (objectPosition === "top") {
          box.style.backgroundPosition = "top";
        }
      }
    },
  };

  const tooltipAction = (node: HTMLElement) => {
    const tp = tippy(node, tooltipOptions);
    return {
      destroy() {
        tp.destroy();
      },
    };
  };
</script>

<div class={`w-full h-full ${containerClass}`}>
  <slot name="info" />
  <div
    data-cover-zoom
    use:tooltipAction
    class="hover:scale-[1.025] hover:shadow-md focus-within:scale-105 focus-within:shadow-md transition-all cursor-pointer w-full h-full relative hover:z-10"
  >
    <a
      tabIndex={0}
      href={workPath(collectionElement.id, collectionElement.gamename)}
      use:link
      class="w-full h-full block"
    >
      {#if collectionElement.thumbnail}
        <img use:sharpCover={collectionElement}
          decoding="async"
          class="rounded w-full h-full"
          class:object-contain={objectFit === "contain"}
          class:object-cover={objectFit === "cover"}
          class:object-top={objectPosition === "top"}
          src={imgSrc}
          alt={`${collectionElement.gamename}のサムネイル`}
          on:error={(e) => {
            const img = e.currentTarget;
            if (img instanceof HTMLImageElement) {
              img.src = "/images/dummy_thumbnail.svg";
            }
          }}
        />
      {:else}
        <div
          class="text-body text-text-primary font-bold px-6 rounded border bg-bg-primary w-full h-full flex items-center justify-center bg-bg-secondary"
        >
          <img
            src="/images/dummy_thumbnail.svg"
            alt=""
            class="w-full h-full object-cover opacity-50"
          />
        </div>
      {/if}
    </a>
  </div>
</div>
