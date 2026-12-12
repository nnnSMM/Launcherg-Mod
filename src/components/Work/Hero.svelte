<script lang="ts">
    import { convertFileSrc } from "@tauri-apps/api/core";
    import type { CollectionElement } from "@/lib/types";
    import { createEventDispatcher } from "svelte";
    import { launchGame } from "@/store/startProcessMap";

    import { open } from "@tauri-apps/plugin-dialog";
    import { commandUpdateGameImage } from "@/lib/command";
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

    function focusViewer(node: HTMLElement) {
        const root = node.getRootNode();
        const previousFocus = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
        node.focus();
        return { destroy() {
            if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
        } };
    }

    const dispatch = createEventDispatcher();

    $: bgImage =
        element.thumbnail && element.thumbnail.trim() !== ""
            ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}`
            : "/images/dummy_thumbnail.svg";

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

    const menuOptions = [
        {
            label: "サムネイルを変更",
            onSelect: async () => {
                const selected = await open({
                    multiple: false,
                    filters: [
                        { name: "Images", extensions: ["png", "jpg", "jpeg"] },
                    ],
                });
                if (typeof selected?.path === "string") {
                    await commandUpdateGameImage(
                        element.id,
                        "thumbnail",
                        selected.path,
                    );
                    element.updatedAt = new Date().toISOString();
                }
            },
        },
    ];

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
    let imageMeasureToken = 0;
    let failedImage = "";

    // 登録時の寸法で領域を予約し、差し替え後は読み込んだ原画の寸法を優先する。
    $: coverWidth = measuredImageWidth || element.thumbnailWidth || 0;
    $: coverHeight = measuredImageHeight || element.thumbnailHeight || 0;
    $: coverRatio = coverWidth > 0 && coverHeight > 0 ? coverWidth / coverHeight : 16 / 9;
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
        const img = new Image();
        try {
            await new Promise<void>((resolve, reject) => {
                img.onload = () => resolve();
                img.onerror = () => reject();
                img.src = src;
            });
            if (token !== imageMeasureToken) return;
            measuredImageWidth = img.naturalWidth;
            measuredImageHeight = img.naturalHeight;
        } catch {
            if (token !== imageMeasureToken) return;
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
    class:cover-framed={sessioned && (coverRatio < 1.24 || (coverWidth > 0 && coverWidth < 360))}
    style:--cover-ratio={sessioned ? coverRatio : null}
    style:--cover-limit={sessioned && coverWidth > 0 ? `${coverWidth * 1.5}px` : null}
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

            <!-- 右側: 浮遊するカバー画像 -->
            <div
                class="work-hero-cover relative z-50 shrink-0 hidden lg:block pointer-events-auto"
                style={sessioned ? undefined : `width: ${floatingImageWidth}px; transform: translate(${floatingImageOffsetX}px, ${floatingImageOffsetY}px);`}
                on:contextmenu={handleContextMenu}
            >
                <div
                    class="rounded-lg overflow-hidden shadow-2xl border border-border-primary transform transition-transform hover:scale-105 duration-300 cursor-pointer"
                    on:click={() => (showFullscreenImage = true)}
                    aria-label="カバー画像を拡大"
                    on:keydown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            showFullscreenImage = true;
                        }
                    }}
                    role="button"
                    tabindex="0"
                >
                    <img
                        src={bgImage}
                        alt="カバー画像"
                        class="w-full h-auto"
                        on:error={handleImageError}
                    />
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
                class="{element.gamename.length > 40
                    ? 'text-2xl'
                    : element.gamename.length > 20
                      ? 'text-3xl'
                      : 'text-4xl'} font-bold text-white leading-tight drop-shadow-lg max-w-4xl"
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

    <!-- Fullscreen Image Viewer -->
    {#if showFullscreenImage}
        <div
            use:focusViewer
            aria-label="カバー画像を閉じる"
            class="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-sm pointer-events-auto"
            on:click={() => (showFullscreenImage = false)}
            on:keydown={(e) => {
                if (e.key === "Escape" || e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    showFullscreenImage = false;
                }
            }}
            role="button"
            tabindex="0"
        >
            <div
                class="flex flex-col items-center max-w-[90vw] max-h-[90vh] w-full h-[80vh]"
            >
                <ZoomableImage
                    src={bgImage}
                    alt={element.gamename}
                    class="max-w-full max-h-full shadow-2xl rounded-lg"
                />
            </div>
        </div>
    {/if}
</div>
