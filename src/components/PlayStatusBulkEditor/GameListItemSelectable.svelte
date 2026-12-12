<script lang="ts">
  import { playStatusLabel } from "@/lib/playStatus";
  import type {
    CollectionElement,
    PlayStatus as PlayStatusType,
  } from "@/lib/types";
  import { PlayStatus as PSConst } from "@/lib/types";
  import { createEventDispatcher } from "svelte";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { theme } from "@/store/theme";
  export let sectioned = false;
  import Icon from "/icon.png";

  export let game: CollectionElement;
  export let isSelected: boolean = false;
  export let previewTargetPlayStatus: PlayStatusType | undefined = undefined;
  export let disabled = false;

  const dispatch = createEventDispatcher<{ toggle: boolean }>();

  const playStatusInfo: Record<
    PlayStatusType,
    {
      label: string;
      icon: string;
      textColorClass: string;
      bgColorClass?: string;
      borderColorClass?: string;
      baseColorCode: string;
      selectedIconColor: string;
    }
  > = {
    [PSConst.Unplayed]: {
      label: "未プレイ",
      icon: "i-material-symbols-play-circle-outline-rounded",
      textColorClass: "text-gray-500 dark:text-gray-400",
      bgColorClass: "bg-gray-100 dark:bg-gray-700",
      borderColorClass: "border-gray-400",
      baseColorCode: "#A0AEC0",
      selectedIconColor: "#FFFFFF",
    },
    [PSConst.Playing]: {
      label: "プレイ中",
      icon: "i-material-symbols-pause-circle-outline-rounded",
      textColorClass: "text-blue-600 dark:text-blue-400",
      bgColorClass: "bg-blue-100 dark:bg-blue-800",
      borderColorClass: "border-blue-500",
      baseColorCode: "#4299E1",
      selectedIconColor: "#FFFFFF",
    },
    [PSConst.Cleared]: {
      label: "クリア済み",
      icon: "i-material-symbols-check-circle-outline-rounded",
      textColorClass: "text-green-600 dark:text-green-400",
      bgColorClass: "bg-green-100 dark:bg-green-800",
      borderColorClass: "border-green-500",
      baseColorCode: "#48BB78",
      selectedIconColor: "#FFFFFF",
    },
    [PSConst.Interrupted]: {
      label: "中断",
      icon: "i-material-symbols-stop-circle-outline-rounded",
      textColorClass: "text-amber-600 dark:text-amber-400",
      bgColorClass: "bg-amber-100 dark:bg-amber-800",
      borderColorClass: "border-amber-500",
      baseColorCode: "#D97706",
      selectedIconColor: "#FFFFFF",
    },
    [PSConst.LegacyShelved]: {
      label: "中断",
      icon: "i-material-symbols-stop-circle-outline-rounded",
      textColorClass: "text-amber-600 dark:text-amber-400",
      bgColorClass: "bg-amber-100 dark:bg-amber-800",
      borderColorClass: "border-amber-500",
      baseColorCode: "#D97706",
      selectedIconColor: "#FFFFFF",
    },
  };

  $: displayPlayStatus =
    isSelected && previewTargetPlayStatus !== undefined
      ? previewTargetPlayStatus
      : game.playStatus;
  $: originalLabel = playStatusLabel[game.playStatus] ?? "不明";
  $: targetLabel = playStatusLabel[displayPlayStatus] ?? "不明";
  $: changed = originalLabel !== targetLabel;
  $: currentStatusInfo = playStatusInfo[displayPlayStatus] || {
    label: "不明",
    icon: "i-material-symbols-help-outline-rounded",
    textColorClass: "text-gray-500 dark:text-gray-400",
    bgColorClass: "bg-gray-100 dark:bg-gray-700",
    borderColorClass: "border-gray-400",
    baseColorCode: "#A0AEC0",
    selectedIconColor: "#FFFFFF",
  };

  $: imageSrcToDisplay = game.icon ? convertFileSrc(game.icon) : Icon;
  let imageHasError = false;
  $: if (game.icon) imageHasError = false;
  const handleImageError = () => {
    imageHasError = true;
  };

  let isHovered = false;

  $: bgColorUnselected = $theme === "light" ? "#E5E7EB" : "#21262d";
  $: bgColorSelected = $theme === "light" ? "#E5E7EB" : "#2d333b";
  $: bgColorHover = $theme === "light" ? "#CBD5E1" : "#30363d";
  $: unplayedColor = $theme === "light" ? "#6B7280" : "#6e7681";
  $: currentStatusColor =
    displayPlayStatus === PSConst.Unplayed
      ? unplayedColor
      : currentStatusInfo.baseColorCode;

  $: currentBgColor = isSelected ? bgColorSelected : bgColorUnselected;
  $: currentHoverBgColor = isHovered ? bgColorHover : currentBgColor;

  $: tileBorderStyle = (() => {
    const color = currentStatusColor;
    if (isSelected) {
      return `border-color: transparent; box-shadow: 0 0 0 4px ${color};`;
    } else if (isHovered) {
      return `border-color: ${color};`;
    } else {
      return `border-color: ${color};`;
    }
  })();

  $: visibleTileRingStyle = sectioned
    ? `box-shadow: none; border-color: ${isSelected ? "rgb(var(--color-accent-primary))" : "var(--color-border-primary)"};`
    : `box-shadow: 0 0 0 ${isSelected ? 4 : 2}px ${currentStatusColor} !important; border-color: transparent !important;`;

  const textColorNormalBase = "#374151";
  const textColorSelected = "#1f2937";

  $: textFillColor = sectioned ? "rgb(var(--color-text-primary))" : isSelected
    ? textColorSelected
    : displayPlayStatus === PSConst.Unplayed
      ? textColorNormalBase
      : currentStatusColor;
  $: textFillColorForLabel = sectioned ? "rgb(var(--color-text-secondary))" : isSelected
    ? textColorSelected
    : displayPlayStatus === PSConst.Unplayed
      ? textColorNormalBase
      : currentStatusColor;
</script>

<button
  class="bulk-game-row w-full flex items-center text-left p-3 rounded-lg border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-bg-primary focus-visible:ring-accent-accent"
  aria-pressed={isSelected}
  title={game.gamename + "\n現在の状態: " + originalLabel + (changed ? "\n変更先: " + targetLabel : "")}
  style="background-color: {sectioned ? `rgb(var(--color-bg-${isSelected || isHovered ? 'tertiary' : 'secondary'}))` : currentHoverBgColor};
         {visibleTileRingStyle}
         min-height: 4rem;
         z-index: {isHovered ? 10 : 1};"
  class:shadow-md={!sectioned && (isHovered || isSelected)}
  on:click={(event) => dispatch("toggle", event.shiftKey)}
  {disabled}
  on:mouseenter={() => (isHovered = true)}
  on:mouseleave={() => (isHovered = false)}
>
  <div
    class="flex-shrink-0 w-10 h-10 mr-3 rounded-md overflow-hidden bg-gray-200 dark:bg-gray-700 flex items-center justify-center border border-gray-300 dark:border-gray-600"
  >
    {#if imageHasError || !game.icon}
      <div
        class="i-material-symbols-image-not-supported-outline text-3xl text-gray-400 dark:text-gray-500"
      ></div>
    {:else}
      <img
        src={imageSrcToDisplay}
        alt=""
        class="w-full h-full object-contain"
        on:error={handleImageError}
        loading="lazy"
      />
    {/if}
  </div>

  <div class="flex-1 min-w-0" style="text-align: left;">
    <p
      class="text-sm font-medium text-gray-800 dark:text-gray-100 truncate"
      style="color: {textFillColor};"
    >
      {game.gamename}
    </p>
    <p class="text-xs truncate" style="color: {textFillColorForLabel};">
      {originalLabel}{#if changed}<span aria-hidden="true"> → </span><span class="sr-only">から変更先 </span><strong>{targetLabel}</strong>{/if}
    </p>
  </div>

  <div class="ml-auto pl-2 flex-shrink-0">
    {#if isSelected}
      <div
        class="i-material-symbols-check-circle-rounded w-5 h-5"
        style="color: {currentStatusColor};"
      ></div>
    {:else}
      <div
        class="i-material-symbols-circle-outline w-5 h-5 text-gray-300 dark:text-gray-600 group-hover:text-gray-400 dark:group-hover:text-gray-500"
      ></div>
    {/if}
  </div>
</button>
