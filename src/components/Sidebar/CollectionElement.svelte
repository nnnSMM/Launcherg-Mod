<script lang="ts">
  import type { CollectionElement } from "@/lib/types";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { link, location } from "svelte-spa-router";
  import ContextMenu from "@/components/UI/ContextMenu.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { commandUpdateGameImage } from "@/lib/command";
  import { createEventDispatcher } from "svelte";
  import { formatLastPlayed } from "@/lib/utils";
  import { workPath } from "@/lib/routeHelper";

  export let collectionElement: CollectionElement;

  const dispatcher = createEventDispatcher();

  let menu = {
    isOpen: false,
    x: 0,
    y: 0,
  };

  const withCacheBuster = (src: string, updatedAt: string) =>
    /^(blob:|data:)/.test(src) ? src : `${src}?v=${updatedAt}`;

  let failedIcon = "";
  $: iconSrc = collectionElement.icon ? withCacheBuster(
    convertFileSrc(collectionElement.icon),
    collectionElement.updatedAt,
  ) : "";

  $: isActive = $location === `/works/${collectionElement.id}`;
  $: lastPlayedText = formatLastPlayed(collectionElement.lastPlayAt);
  $: isLightTheme =
    document?.documentElement?.dataset.theme === "light";
  $: itemStateClass = isActive
    ? isLightTheme
      ? "bg-bg-button-hover/50"
      : "bg-bg-button-hover/35"
    : isLightTheme
      ? "hover:bg-bg-button-hover/50"
      : "hover:bg-bg-button-hover/35";

  const handleContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    menu = {
      isOpen: true,
      x: e.clientX,
      y: e.clientY,
    };
  };

  const menuOptions = [
    {
      label: "アイコンを変更",
      onSelect: async () => {
        const selected = await open({
          multiple: false,
          filters: [{ name: "画像", extensions: ["png", "jpg", "jpeg"] }],
        });
        if (typeof selected?.path === "string") {
          await commandUpdateGameImage(
            collectionElement.id,
            "icon",
            selected.path,
          );
          // アイコン変更後、画像の再フェッチを促すためupdatedAtを更新
          collectionElement.updatedAt = new Date().toISOString();
        }
      },
    },
  ];

  let currentTitle = "";

  function handleMouseEnter(e: MouseEvent) {
    const target = e.currentTarget as HTMLElement;
    const titleElement = target.querySelector(".truncate") as HTMLElement;
    if (titleElement) {
      if (titleElement.scrollWidth > titleElement.clientWidth) {
        currentTitle = collectionElement.gamename;
      } else {
        currentTitle = "";
      }
    }
  }

  function handleMouseLeave() {
    currentTitle = "";
  }
</script>

<div
  class="library-item flex items-center py-1 px-2 mx-2 rounded-lg transition-all overflow-hidden group relative {itemStateClass}"
  on:contextmenu={handleContextMenu}
>
  {#if isActive}
    <div
      class="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-accent-accent rounded-r-full"
    />
  {/if}
  <a
    href={workPath(collectionElement.id, collectionElement.gamename)}
    class="flex flex-1 w-full items-center gap-3 min-w-0 focus-visible:ring-2 focus-visible:ring-accent-accent rounded"
    aria-current={isActive ? "page" : undefined}
    title={currentTitle || undefined}
    on:mouseenter={handleMouseEnter}
    on:mouseleave={handleMouseLeave}
    use:link
  >
    {#if iconSrc && failedIcon !== iconSrc}
      <img alt="" src={iconSrc} class="h-5 w-5 rounded-sm object-cover shadow-sm shrink-0"
        loading="lazy" on:error={() => failedIcon = iconSrc} />
    {:else}
      <span class="initial h-5 w-5 rounded-sm bg-bg-tertiary text-xs grid place-items-center shrink-0" aria-hidden="true">
        {Array.from(collectionElement.gamename.trim())[0] || "–"}
      </span>
    {/if}
    <div class="min-w-0 flex-1">
      <div
        class="text-xs font-medium text-text-secondary group-hover:text-text-primary truncate transition-colors"
      >
        {collectionElement.gamename}
      </div>
    </div>
  </a>
</div>

{#if menu.isOpen}
  <ContextMenu
    x={menu.x}
    y={menu.y}
    options={menuOptions}
    disableHover
    on:close={() => (menu.isOpen = false)}
  />
{/if}
