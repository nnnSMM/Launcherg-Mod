<script lang="ts">
    import { convertFileSrc } from "@tauri-apps/api/core";
    import type { CollectionElement } from "@/lib/types";
    import { createEventDispatcher, onDestroy } from "svelte";
    import { getWorkPalette, initialCoverPalette, rememberCoverPalette, sampleCover } from "./workPalette";
    import { workHero } from "./workHero";
    import { launchGame } from "@/store/startProcessMap";

    import { open } from "@tauri-apps/plugin-dialog";
    import { commandGetCollectionElement, commandUpdateGameImage } from "@/lib/command";
    import { showErrorToast } from "@/lib/toast";
    import ContextMenu from "@/components/UI/ContextMenu.svelte";
    import ZoomableImage from "@/components/UI/ZoomableImage.svelte";

    export let element: CollectionElement;
    export let offset: number = 0;
    export let heroHeight: number = 0;
    export let glassBoundaryY: number = 0;
    export let sessioned = false;
    export let editorial = false;
    export let inspector = false;
    export let indexed = false;

    let viewer: ZoomableImage;
    let viewerDialog: HTMLDialogElement;
    let coverButton: HTMLDivElement;
    let scale = 1;
    let isZoomed = false;

    function openViewer(dialog: HTMLDialogElement) {
        coverButton.focus({ preventScroll: true });
        dialog.showModal();
        return { destroy: () => dialog.close() };
    }

    function handleViewerKey(event: KeyboardEvent) {
        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
        if (event.key === "+" || event.key === "=") viewer.zoomBy(1.25);
        else if (event.key === "-") viewer.zoomBy(0.8);
        else if (event.key === "0") viewer.resetZoom();
        else if (event.key === "Escape") viewerDialog.close();
        else return;
        event.preventDefault();
        event.stopPropagation();
    }

    const dispatch = createEventDispatcher();

    $: coverSource = element.thumbnail?.trim() ? convertFileSrc(element.thumbnail) : "";
    $: bgImage = !coverSource ? "/images/dummy_thumbnail.svg"
        : /^(blob:|data:)/.test(coverSource) ? coverSource : `${coverSource}?v=${element.updatedAt}`;

    const handleImageError = (e: Event) => {
        const img = e.target as HTMLImageElement;
        if (img.getAttribute("src") !== "/images/dummy_thumbnail.svg") {
            img.src = "/images/dummy_thumbnail.svg";
        }
    };

    let heroWidth = 0;

    let menu = {
        isOpen: false,
        x: 0,
        y: 0,
    };

    const handleContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        menu = {
            isOpen: true,
            x: e.clientX,
            y: e.clientY,
        };
    };

    let changingCover = false;
    async function changeCover() {
        if (changingCover) return;
        const id = element.id;
        changingCover = true;
        try {
            const selected = await open({
                multiple: false,
                filters: [{ name: "画像", extensions: ["png", "jpg", "jpeg"] }],
            });
            if (!selected?.path || element.id !== id) return;
            await commandUpdateGameImage(id, "thumbnail", selected.path);
            const fresh = await commandGetCollectionElement(id);
            if (element.id !== id) return;
            element = {
                ...element,
                thumbnail: fresh.thumbnail,
                thumbnailWidth: fresh.thumbnailWidth,
                thumbnailHeight: fresh.thumbnailHeight,
                // Native replaces the file in place and may omit updatedAt.
                updatedAt: new Date().toISOString(),
            };
        } catch (error) {
            console.error("Failed to update cover:", error);
            showErrorToast("サムネイルを更新できませんでした");
        } finally {
            changingCover = false;
        }
    }

    const menuOptions = [{ label: "サムネイルを変更", onSelect: changeCover }];

    function activateCover() {
        if (sessioned && noArt) void changeCover();
        else showFullscreenImage = true;
    }

    const handlePlay = async (
        e: CustomEvent<{ isAdmin: boolean | undefined }>,
    ) => {
        try {
            await launchGame(element.id, !!e.detail.isAdmin);
            dispatch("play");
        } catch (error) {
            console.error("Failed to play game:", error);
        }
    };

    let showFullscreenImage = false;
    let innerWidth = 0;
    let measuredImageWidth = 0;
    let measuredImageHeight = 0;
    const palette = getWorkPalette();
    let imageMeasureToken = 0;
    onDestroy(() => { imageMeasureToken++; });
    let failedImage = "";

    // 登録時の寸法で領域を予約し、差し替え後は読み込んだ原画の寸法を優先する。
    $: hero = workHero(element, measuredImageWidth, measuredImageHeight);
    $: noArt = bgImage === "/images/dummy_thumbnail.svg" || failedImage === bgImage;

    $: TARGET_AREA = innerWidth < 1280 ? 90000 : 130000;

    $: if (bgImage) {
        measureImageSize(bgImage);
    }

    async function measureImageSize(src: string) {
        const token = ++imageMeasureToken;
        measuredImageWidth = 0;
        measuredImageHeight = 0;
        failedImage = "";
        const sample = palette && !/(?:^|\/)images\/dummy_thumbnail\.svg(?:\?|$)/.test(src);
        const id = element.id;
        palette?.set(sample ? initialCoverPalette(id, src) : null);
        const img = new Image();
        if (sample && /^(?:asset:|https?:\/\/asset\.localhost\/)/i.test(src)) {
            img.crossOrigin = "anonymous";
        }
        try {
            await new Promise<void>((resolve, reject) => {
                img.onload = () => resolve();
                img.onerror = () => {
                    // If the asset host disallows canvas reads, still measure it normally.
                    if (!img.crossOrigin || token !== imageMeasureToken) return reject();
                    img.removeAttribute("crossorigin");
                    img.src = src;
                };
                img.src = src;
                // The library may already have decoded this exact version of the cover.
                if (img.complete && img.naturalWidth) resolve();
            });
            if (token !== imageMeasureToken) return;
            measuredImageWidth = img.naturalWidth;
            measuredImageHeight = img.naturalHeight;
            if (sample) {
                const colors = img.naturalWidth && img.naturalHeight ? sampleCover(img) : null;
                rememberCoverPalette(id, src, colors);
                palette.set(colors);
            }
        } catch {
            if (token !== imageMeasureToken) return;
            if (sample) rememberCoverPalette(id, src, null);
            palette?.set(null);
            failedImage = src;
        }
    }

    $: imageWidth = (() => {
        const width = element.thumbnailWidth || measuredImageWidth || 16;
        const height = element.thumbnailHeight || measuredImageHeight || 9;
        const ratio = width / height;
        return Math.sqrt(TARGET_AREA * ratio);
    })();

    $: floatingImageWidth = imageWidth * 0.6;
    $: imageAspectRatio =
        (element.thumbnailWidth || measuredImageWidth || 16) /
        (element.thumbnailHeight || measuredImageHeight || 9);
    $: imageHeight = floatingImageWidth / imageAspectRatio;
    $: boundaryOverlap = imageHeight * -0.1;
    $: floatingImageOffsetY = Math.max(
        0,
        glassBoundaryY - imageHeight + boundaryOverlap,
    );
    $: floatingImageOffsetX = floatingImageWidth * 0.08;
</script>

<svelte:window bind:innerWidth />

<div
    bind:clientWidth={heroWidth}
    bind:clientHeight={heroHeight}
    class="relative z-30 w-full min-h-[60vh] min-h-[300px] group flex flex-col pointer-events-none"
    class:session-work-hero={sessioned}
    class:cover-missing={sessioned && noArt}
    class:cover-framed={sessioned && !noArt && hero.framed}
    class:cover-wide={sessioned && !noArt && !hero.framed}
    style:--cover-ratio={sessioned ? hero.ratio : null}
    style:--cover-limit={sessioned ? hero.limit : null}
    class:atelier-work-hero={editorial}
    class:orbit-work-hero={inspector}
    class:orbit-hero-overlay={inspector && (showFullscreenImage || menu.isOpen)}
    class:index-work-hero={indexed}
    class:index-hero-overlay={indexed && (showFullscreenImage || menu.isOpen)}
    class:session-hero-overlay={sessioned && (showFullscreenImage || menu.isOpen)}
>
    {#if sessioned}
        <div class="session-art-backdrop" aria-hidden="true"><img src={bgImage} alt="" on:error={handleImageError} /></div>
    {/if}
    <!-- Content -->
    <div
        class="work-hero-content relative z-10 flex-1 flex flex-col justify-between pt-12 px-12 pb-24 pointer-events-none"
    >
        <!-- Top: Title Section -->
        <div
            class="work-hero-cover-row flex items-start justify-between gap-12 pointer-events-none"
        >
            <div class="flex-1"></div>

            <!-- カバー画像 -->
            <div
                class="work-hero-cover relative z-50 shrink-0 hidden lg:block pointer-events-auto"
                style={sessioned ? undefined : `width: ${floatingImageWidth}px; transform: translate(${floatingImageOffsetX}px, ${floatingImageOffsetY}px);`}
                on:contextmenu={handleContextMenu}
            >
                <div
                    class="rounded-lg overflow-hidden shadow-2xl border border-border-primary transform transition-transform hover:scale-105 duration-300 cursor-pointer"
                    on:click={activateCover}
                    bind:this={coverButton}
                    aria-label={sessioned && noArt ? "サムネイルを変更" : "カバー画像を拡大"}
                    on:keydown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            activateCover();
                        }
                    }}
                    role="button"
                    tabindex="0"
                >
                    {#if sessioned && noArt}
                        <span class="missing-cover">サムネイルを変更</span>
                    {:else}
                        <img
                            src={bgImage}
                            alt="カバー画像"
                            class="w-full h-auto"
                            on:error={handleImageError}
                        />
                    {/if}
                </div>
            </div>
        </div>

        <!-- Bottom: Title Section -->
        <div
            class="work-hero-heading pointer-events-none transition-transform duration-300 ease-out"
            style={sessioned ? undefined : `transform: translateY(-${offset}px);`}
        >
            {#if element.playStatus === 2}
                <div
                    class="inline-block px-3 py-1 rounded-full bg-accent-success/30 text-accent-success text-sm font-bold mb-4 border border-accent-success/100"
                >
                    クリア済み
                </div>
            {/if}
            <h1
                class="{hero.titleSize} font-bold text-white leading-tight drop-shadow-lg max-w-4xl"
            >
                {element.gamename}
            </h1>
            {#if sessioned}<p class="session-work-brand">{element.brandname}</p>{/if}
        </div>
    </div>

    {#if menu.isOpen}
        <ContextMenu
            x={menu.x}
            y={menu.y}
            options={menuOptions}
            on:close={() => (menu.isOpen = false)}
        />
    {/if}

    {#if showFullscreenImage}
        <dialog
            class="cover-viewer"
            bind:this={viewerDialog}
            aria-label={element.gamename}
            use:openViewer
            on:close={() => (showFullscreenImage = false)}
            on:keydown={handleViewerKey}
        >
            <header>
                <strong>{element.gamename}</strong>
                {#if measuredImageWidth && measuredImageHeight}
                    <span>{measuredImageWidth} × {measuredImageHeight}</span>
                {/if}
                <button type="button" aria-label="カバー画像を閉じる" title="閉じる（Esc）" on:click={() => viewerDialog.close()}>
                    <span class="i-material-symbols-close-rounded" />
                </button>
            </header>
            <div class="viewer-image" role="presentation" on:click={() => viewerDialog.close()}>
                <ZoomableImage bind:this={viewer} bind:scale bind:isZoomed src={bgImage} alt={element.gamename} />
            </div>
            <footer>
                <button type="button" aria-label="縮小" title="縮小（−）" aria-disabled={!isZoomed} on:click={() => viewer.zoomBy(0.8)}>
                    <span class="i-material-symbols-remove-rounded" />
                </button>
                <output aria-label="表示倍率">{Math.round(scale * 100)}%</output>
                <button type="button" aria-label="拡大" title="拡大（＋）" on:click={() => viewer.zoomBy(1.25)}>
                    <span class="i-material-symbols-add-rounded" />
                </button>
                <button type="button" title="全体を表示（0）" on:click={() => viewer.resetZoom()}>全体を表示</button>
            </footer>
        </dialog>
    {/if}
</div>

<style>
    .missing-cover {
        display: grid;
        place-items: center;
        height: 100%;
        background: rgb(var(--color-bg-tertiary));
        color: var(--highlight);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
    }
    .missing-cover:hover { background: var(--selection); }
    .cover-viewer {
        width: 100%;
        height: 100%;
        max-width: none;
        max-height: none;
        padding: 0;
        margin: 0;
        border: 0;
        background: rgb(var(--color-bg-primary));
        color: rgb(var(--color-text-primary));
        pointer-events: auto;
        overflow: hidden;
        font-variant-numeric: tabular-nums;
    }
    .cover-viewer[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }
    .viewer-image { min-width: 0; cursor: zoom-out; }
    header, footer { display: flex; align-items: center; gap: 10px; padding: 8px 16px; }
    header strong { font-size: 14px; margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    header > span { color: rgb(var(--color-text-tertiary)); font-size: 12px; white-space: nowrap; }
    footer { justify-content: center; font-size: 13px; }
    output { min-width: 54px; text-align: center; }
    button {
        display: grid;
        place-items: center;
        min-width: 40px;
        height: 40px;
        color: inherit;
        border-radius: 8px;
        background: transparent;
        cursor: pointer;
    }
    button span { width: 20px; height: 20px; }
    footer button:last-child { padding-inline: 12px; background: rgb(var(--color-bg-button)); }
    button:hover, footer button:last-child:hover { background: rgb(var(--color-bg-button-hover)); }
    button[aria-disabled="true"] { color: #858c99; cursor: default; background: transparent; }
    .cover-viewer button:focus-visible { outline: 2px solid var(--highlight) !important; outline-offset: -2px; }
    @media (max-width: 480px) {
        header > span { display: none; }
        header, footer { padding-inline: 8px; gap: 4px; }
    }
</style>
