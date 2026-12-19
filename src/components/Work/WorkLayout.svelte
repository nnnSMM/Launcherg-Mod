<script lang="ts">
  import { hasContext, onDestroy, onMount, setContext } from "svelte";
  import { theme } from "@/store/theme";
  import { NATIVE_PRESENTATION_CONTEXT } from "@/lib/nativePresentation";
  import { WORK_PALETTE, channels, WORK_COLOR, createWorkColors } from "./workPalette";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import WorkLoading from "./WorkLoading.svelte";
  import Hero from "@/components/Work/Hero.svelte";
  import GlassInfo from "@/components/Work/GlassInfo.svelte";
  import {
    computeWorkLayoutCanvasPlan,
    createAnimationFrameScheduler,
    createLatestImageLoader,
    ensureCanvasBackingStore,
    hasStableWorkLayoutMeasurements,
    releaseCanvasBackingStores,
    WORK_LAYOUT_CANVAS_FILTER,
  } from "@/components/Work/workLayoutCanvas";
  import type { Work, CollectionElement } from "@/lib/types";

  export let sectioned = false;
  export let presentation: import("@/lib/designPack").NativeLayout | undefined = undefined;
  export let work: Work;
  export let element: CollectionElement;
  export let scrollY: number = 0;
  const isDemoBuild = import.meta.env.BASE_URL === "./";

  // A palette belongs to this detail view only. Embedded designs own their colors.
  // undefined is still measuring, null shows the default theme when the cover is unavailable or skipped.
  const colors = createWorkColors();
  const palette = colors.palette;
  const themeable = sectioned && !presentation && !hasContext(NATIVE_PRESENTATION_CONTEXT);
  if (themeable) {
    setContext(WORK_PALETTE, palette);
    setContext(WORK_COLOR, colors);
  }
  $: if (themeable) colors.select(element.id);

  let actualRenderedH = 0;
  let heroHeight = 0;
  let innerHeight = 0;
  let layoutWidth = 0;
  let layoutHeight = 0;

  // Glass が Hero にどれだけ食い込むか（Hero.svelte と同期）
  $: defaultNegativeMargin = Math.min(Math.max(48, innerHeight * 0.08), 96);

  // 画像が Hero コンテナより短い場合に、コンテンツを持ち上げるためのオフセットを計算
  $: offset = Math.max(0, heroHeight - actualRenderedH);

  // 下限（画像の下端）を守りつつ、40px 下に下げるための有効オフセット
  $: effectiveOffset = Math.max(0, offset - 40);
  $: layoutReady = hasStableWorkLayoutMeasurements(
    innerHeight,
    heroHeight,
    actualRenderedH,
  );

  // 背景描画ロジックの移行
  $: bgImage =
    element.thumbnail && element.thumbnail.trim() !== ""
      ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}`
      : "/images/dummy_thumbnail.svg";

  let loadedImage: HTMLImageElement | null = null;
  let canvasEl: HTMLCanvasElement;
  let containerEl: HTMLDivElement;
  let off0Canvas: HTMLCanvasElement | null = null;
  let off1Canvas: HTMLCanvasElement | null = null;
  let off2Canvas: HTMLCanvasElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let destroyed = false;
  const fallbackImage = "/images/dummy_thumbnail.svg";

  const renderScheduler = createAnimationFrameScheduler(() =>
    renderBgToCanvas(),
  );
  const imageLoader = createLatestImageLoader({
    createImage: () => new Image(),
    onLoad: (image) => {
      loadedImage = image;
      renderScheduler.request();
    },
    onError: (error, src) => {
      console.error("Failed to preload layout background image:", error);
      if (src !== fallbackImage) {
        imageLoader.load(fallbackImage);
        return;
      }
      actualRenderedH = Math.max(1, Math.round(layoutWidth * 9 / 16));
    },
  });

  $: if (bgImage && !sectioned) {
    actualRenderedH = 0;
    loadedImage = null;
    imageLoader.load(bgImage);
  }

  function clearCanvas(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.filter = "none";
    ctx.clearRect(0, 0, width, height);
  }

  function renderBgToCanvas() {
    if (destroyed || !canvasEl || !containerEl || !loadedImage) return;

    const w = layoutWidth;
    const h = layoutHeight;
    if (!w || !h) return;

    ensureCanvasBackingStore(canvasEl, w, h);

    const ctx = canvasEl.getContext("2d");
    if (!ctx) return;
    clearCanvas(ctx, canvasEl.width, canvasEl.height);

    const img = loadedImage;
    const scale = w / img.naturalWidth;
    const renderedH = Math.round(img.naturalHeight * scale);

    // 実際の画像の高さを更新
    if (Math.abs(actualRenderedH - renderedH) > 0.5) {
      actualRenderedH = renderedH;
    }

    // ガラスの上端位置（Hero 内の計算を模倣）
    const glassTopY = heroHeight - defaultNegativeMargin - effectiveOffset;
    const bleedStartY = Math.min(renderedH, glassTopY + 50);

    ctx.filter = "none";
    const sourceHeight = bleedStartY / scale;
    ctx.drawImage(
      img,
      0, 0, img.naturalWidth, sourceHeight,
      0, 0, w, bleedStartY
    );

    if (h > bleedStartY) {
      const tileH = bleedStartY;
      const iw = img.naturalWidth;
      const plan = computeWorkLayoutCanvasPlan(w, h, tileH);
      if (!plan) return;

      off0Canvas ??= document.createElement("canvas");
      off1Canvas ??= document.createElement("canvas");
      off2Canvas ??= document.createElement("canvas");

      const off0 = off0Canvas;
      const off1 = off1Canvas;
      const off2 = off2Canvas;

      ensureCanvasBackingStore(
        off0,
        plan.tileBackingSize[0],
        plan.tileBackingSize[1],
      );
      const off0Ctx = off0.getContext("2d");
      if (!off0Ctx) return;
      clearCanvas(off0Ctx, off0.width, off0.height);
      off0Ctx.drawImage(
        img,
        0, 0, iw, sourceHeight,
        0, 0, plan.tileWidth, plan.tileHeight
      );

      ensureCanvasBackingStore(
        off1,
        plan.mosaicBackingSize[0],
        plan.mosaicBackingSize[1],
      );
      const off1Ctx = off1.getContext("2d");
      if (!off1Ctx) return;
      clearCanvas(off1Ctx, off1.width, off1.height);

      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) {
          const flipX = col !== 1;
          const flipY = row !== 1;
          off1Ctx.save();
          off1Ctx.translate(
            col * plan.tileWidth +
              (flipX ? plan.tileWidth : 0),
            row * plan.tileHeight +
              (flipY ? plan.tileHeight : 0),
          );
          off1Ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
          off1Ctx.drawImage(off0, 0, 0);
          off1Ctx.restore();
        }
      }

      ensureCanvasBackingStore(
        off2,
        plan.mosaicBackingSize[0],
        plan.mosaicBackingSize[1],
      );
      const off2Ctx = off2.getContext("2d");
      if (!off2Ctx) return;
      clearCanvas(off2Ctx, off2.width, off2.height);
      off2Ctx.filter = WORK_LAYOUT_CANVAS_FILTER;
      off2Ctx.drawImage(off1, 0, 0);

      // 反転部分をページ最下部まで「伸ばして」描画
      ctx.drawImage(
        off2,
        ...plan.outputSourceRect,
        ...plan.outputDestinationRect,
      );
    }
  }

  $: glassTopY = heroHeight - defaultNegativeMargin - effectiveOffset;

  onMount(() => {
    if (!containerEl) return;
    resizeObserver = new ResizeObserver(() => renderScheduler.request());
    resizeObserver.observe(containerEl);
    renderScheduler.request();
  });

  onDestroy(() => {
    destroyed = true;
    resizeObserver?.disconnect();
    resizeObserver = null;
    imageLoader.dispose();
    renderScheduler.dispose();
    loadedImage = null;
    releaseCanvasBackingStores([
      canvasEl,
      off0Canvas,
      off1Canvas,
      off2Canvas,
    ]);
    off0Canvas = null;
    off1Canvas = null;
    off2Canvas = null;
  });

  $: if (canvasEl && (layoutWidth || layoutHeight || heroHeight)) {
    renderScheduler.request();
  }
</script>

<svelte:window bind:innerHeight />
{#if presentation === "atelier" || presentation === "orbit" || presentation === "index"}
  <div class="{presentation}-work">
    <Hero {element} editorial={presentation === "atelier"} inspector={presentation === "orbit"} indexed={presentation === "index"} />
    <GlassInfo {work} {element} />
  </div>
{:else if sectioned}
  {#if $palette === undefined}
    <WorkLoading params={{ id: String(element.id) }} onSkip={() => palette.set(null)} />
  {/if}
  <div
    style:display={$palette === undefined ? "none" : undefined}
    class="session-work w-full min-w-0"
    class:work-tinted={!!$palette}
    style:--work-tint={$palette?.tint}
    style:--work-action={$palette?.action}
    style:--work-ink={$palette && channels($palette[$theme])}
  >
    <Hero {element} sessioned />
    <GlassInfo {work} {element} journal={presentation === "folio"} />
  </div>
{:else}

<div 
  class="w-full min-h-full relative bg-transparent" 
  bind:clientWidth={layoutWidth}
  bind:clientHeight={layoutHeight}
>
  <!-- 背景描画レイヤー（Hero 内から移行） -->
  <div class="absolute inset-0 z-0 overflow-hidden pointer-events-none">
    <!-- SVGフィルター定義 -->
    <svg style="position: absolute; width: 0; height: 0; overflow: hidden;">
      <defs>
        <filter id="ink-water" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
          <feTurbulence type="turbulence" baseFrequency="0.008 0.006" numOctaves="4" seed="8" result="turbulence" />
          <feDisplacementMap in="SourceGraphic" in2="turbulence" scale="120" xChannelSelector="R" yChannelSelector="G" result="displaced" />
          <feGaussianBlur in="displaced" stdDeviation="20" />
        </filter>
      </defs>
    </svg>

    <div
      bind:this={containerEl}
      class="w-full h-full overflow-hidden"
      style="transform: translateY({scrollY * 0.65}px); will-change: transform;"
    >
      <canvas
        bind:this={canvasEl}
        class="blur-[2px] opacity-100"
        style="display: block; width: 100%; height: 100%;"
      />
      <!-- 背景色オーバーレイ: 曇りグラス効果（画像端とGlass端の「より高い方」から開始） -->
      <div
        class="absolute left-0 right-0 bg-bg-primary/40 border-t border-border-primary"
        style="top: {Math.min(actualRenderedH, glassTopY) + 30}px; bottom: 0; backdrop-filter: blur(24px);"
      />
    </div>
  </div>

  <div
    class:invisible={!layoutReady}
    aria-busy={!layoutReady}
  >
    <Hero
      {element}
      offset={effectiveOffset}
      glassBoundaryY={glassTopY}
      bind:heroHeight
    />

    <div
      class="relative w-full max-w-[1600px] mx-auto z-10"
      style="margin-top: -{effectiveOffset + defaultNegativeMargin}px;"
    >
      <GlassInfo {work} {element} />
    </div>
  </div>
</div>

{/if}
