<script lang="ts">
    import { createEventDispatcher, onDestroy, tick } from "svelte";

    export let src: string;
    export let alt: string = "";
    let className = "";
    export { className as class };

    export let scale = 1;
    export let isZoomed = false; // Expose zoom state relative to "fit"

    let containerWidth = 0;
    let containerHeight = 0;
    let naturalWidth = 0;
    let naturalHeight = 0;

    let translateX = 0;
    let translateY = 0;

    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let wasDragged = false;
    let isImagePositioned = false;
    let hasInitialLayout = false;

    // Limits
    let minScale = 0.1;
    let maxScale = 8.0;
    let fitScale = 1.0;

    let imgElement: HTMLImageElement | undefined;
    let displayedSrc = "";
    let activeSrc = "";
    let srcRequestId = 0;
    let cancelPendingPreload: (() => void) | null = null;
    let displayedLoadTimeout: number | null = null;
    let isDestroyed = false;
    let didImageFail = false;
    let hasValidDisplayedImage = false;

    const IMAGE_PRELOAD_TIMEOUT_MS = 15_000;

    const dispatch = createEventDispatcher();

    const dispatchReady = () => {
        void tick().then(() => {
            if (!isDestroyed) {
                dispatch("ready");
            }
        });
    };

    const clearDisplayedLoadTimeout = () => {
        if (displayedLoadTimeout !== null) {
            window.clearTimeout(displayedLoadTimeout);
            displayedLoadTimeout = null;
        }
    };

    const resetInteractiveState = () => {
        naturalWidth = 0;
        naturalHeight = 0;
        scale = 1;
        translateX = 0;
        translateY = 0;
        isZoomed = false;
        isDragging = false;
        wasDragged = false;
        isImagePositioned = false;
        hasInitialLayout = false;
    };

    const applyInitialLayout = (width: number, height: number): boolean => {
        if (!width || !height || !containerWidth || !containerHeight) {
            return false;
        }

        naturalWidth = width;
        naturalHeight = height;

        const scaleX = containerWidth / width;
        const scaleY = containerHeight / height;
        fitScale = Math.min(scaleX, scaleY);
        minScale = fitScale;
        scale = fitScale;
        centerImage();

        isImagePositioned = true;
        hasInitialLayout = true;
        dispatchReady();

        return true;
    };

    const showFailureFallback = (failedSrc: string, requestId: number) => {
        if (
            isDestroyed ||
            requestId !== srcRequestId ||
            activeSrc !== failedSrc
        ) {
            return;
        }

        const wasReady = hasInitialLayout;
        clearDisplayedLoadTimeout();
        displayedSrc = "";
        didImageFail = true;
        hasValidDisplayedImage = false;
        resetInteractiveState();
        if (!wasReady) {
            // ScreenshotWindow waits for this event before revealing the
            // window. A broken image must not leave that window hidden.
            dispatchReady();
        }
    };

    const armDisplayedLoadTimeout = (
        nextSrc: string,
        requestId: number,
    ) => {
        clearDisplayedLoadTimeout();
        displayedLoadTimeout = window.setTimeout(() => {
            displayedLoadTimeout = null;
            showFailureFallback(nextSrc, requestId);
        }, IMAGE_PRELOAD_TIMEOUT_MS);
    };

    const swapDisplayedSource = (
        nextSrc: string,
        width: number,
        height: number,
    ) => {
        if (isDestroyed) return;
        resetInteractiveState();
        const hasLayout = applyInitialLayout(width, height);
        displayedSrc = nextSrc;
        didImageFail = false;
        hasValidDisplayedImage = width > 0 && height > 0;

        if (!hasLayout) {
            naturalWidth = width;
            naturalHeight = height;
        }
    };

    const preloadAndSwap = async (nextSrc: string, requestId: number) => {
        const preloadImage = new Image();
        const dimensions = await new Promise<{
            width: number;
            height: number;
        } | null>((resolve) => {
            let isSettled = false;
            const finish = (
                result: { width: number; height: number } | null,
                cancelImage = false,
            ) => {
                if (isSettled) return;
                isSettled = true;
                window.clearTimeout(timeout);
                preloadImage.onload = null;
                preloadImage.onerror = null;
                if (cancelImage) {
                    preloadImage.src = "";
                }
                if (cancelPendingPreload === cancel) {
                    cancelPendingPreload = null;
                }
                resolve(result);
            };

            preloadImage.onload = () => {
                finish({
                    width: preloadImage.naturalWidth,
                    height: preloadImage.naturalHeight,
                });
            };

            preloadImage.onerror = () => {
                finish(null);
            };

            const timeout = window.setTimeout(
                () => finish(null, true),
                IMAGE_PRELOAD_TIMEOUT_MS,
            );
            const cancel = () => finish(null, true);
            cancelPendingPreload = cancel;
            preloadImage.src = nextSrc;
        });

        if (
            isDestroyed ||
            requestId !== srcRequestId ||
            activeSrc !== nextSrc
        ) {
            return;
        }
        if (!dimensions?.width || !dimensions.height) {
            if (hasValidDisplayedImage) {
                didImageFail = true;
            } else {
                showFailureFallback(nextSrc, requestId);
            }
            return;
        }
        swapDisplayedSource(nextSrc, dimensions.width, dimensions.height);
        armDisplayedLoadTimeout(nextSrc, requestId);
    };

    $: if (!src) {
        srcRequestId += 1;
        cancelPendingPreload?.();
        clearDisplayedLoadTimeout();
        activeSrc = "";
        displayedSrc = "";
        didImageFail = false;
        hasValidDisplayedImage = false;
        resetInteractiveState();
    } else if (src !== activeSrc) {
        cancelPendingPreload?.();
        activeSrc = src;
        const requestId = ++srcRequestId;
        didImageFail = false;
        if (displayedSrc) {
            void preloadAndSwap(src, requestId);
        } else {
            // Keep the initial path identical to the legacy behavior: the DOM
            // image starts loading immediately and owns the ready event.
            swapDisplayedSource(src, 0, 0);
            armDisplayedLoadTimeout(src, requestId);
        }
    }

    export function resetZoom() {
        if (!naturalWidth || !containerWidth || !containerHeight) return;

        // Calculate fit scale
        const scaleX = containerWidth / naturalWidth;
        const scaleY = containerHeight / naturalHeight;
        fitScale = Math.min(scaleX, scaleY);

        minScale = fitScale;
        scale = fitScale;

        centerImage();
        isZoomed = false;
    }

    function centerImage() {
        if (!naturalWidth || !containerWidth || !containerHeight) return;
        translateX = (containerWidth - naturalWidth * scale) / 2;
        translateY = (containerHeight - naturalHeight * scale) / 2;
    }

    function onImageLoad(event: Event) {
        const loadedImage = event.currentTarget as HTMLImageElement;
        if (isDestroyed || loadedImage !== imgElement) {
            return;
        }
        if (!loadedImage.naturalWidth || !loadedImage.naturalHeight) {
            return;
        }

        clearDisplayedLoadTimeout();
        didImageFail = false;
        hasValidDisplayedImage = true;
        naturalWidth = loadedImage.naturalWidth;
        naturalHeight = loadedImage.naturalHeight;
    }

    function onImageError(event: Event) {
        const failedImage = event.currentTarget as HTMLImageElement;
        if (isDestroyed || failedImage !== imgElement) {
            return;
        }
        showFailureFallback(displayedSrc, srcRequestId);
    }

    onDestroy(() => {
        isDestroyed = true;
        srcRequestId += 1;
        cancelPendingPreload?.();
        cancelPendingPreload = null;
        clearDisplayedLoadTimeout();
        if (imgElement) {
            imgElement.onload = null;
            imgElement.onerror = null;
            imgElement.src = "";
        }
    });

    // Wait until both image and container are measurable, then show fitted image.
    $: if (
        naturalWidth &&
        naturalHeight &&
        containerWidth &&
        containerHeight &&
        !hasInitialLayout
    ) {
        resetZoom();
        isImagePositioned = true;
        hasInitialLayout = true;

        dispatchReady();
    }

    // Reactive update for resize
    $: if (containerWidth && containerHeight && naturalWidth) {
        // Recalculate fit
        const scaleX = containerWidth / naturalWidth;
        const scaleY = containerHeight / naturalHeight;
        const newFit = Math.min(scaleX, scaleY);

        // If we were at the old fit scale (approx), simplify update to new fit
        // Avoid cycle by not reading isZoomed reactive var here, but calculating logic locally or just checking scale
        if (Math.abs(scale - fitScale) < 0.001) {
            scale = newFit;
            centerImage();
        }

        fitScale = newFit;
        minScale = newFit;
    }

    // Update isZoomed
    $: isZoomed = scale > fitScale * 1.001;

    function handleWheel(e: WheelEvent) {
        e.preventDefault();
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        zoomBy(1 - Math.sign(e.deltaY) * 0.15, e.clientX - rect.left, e.clientY - rect.top);
    }

    export function zoomBy(multiplier: number, x = containerWidth / 2, y = containerHeight / 2) {
        if (!hasInitialLayout || multiplier <= 0 || !Number.isFinite(multiplier)) return;
        const oldScale = scale;
        // Clamp
        let newScale = scale * multiplier;
        newScale = Math.min(Math.max(minScale, newScale), maxScale);

        if (newScale <= minScale * 1.01) {
            newScale = minScale;
            scale = minScale;
            centerImage();
            return;
        }

        // Keep the wheel pointer or toolbar zoom center anchored to the same pixel.
        const ratio = newScale / oldScale;
        translateX = x - (x - translateX) * ratio;
        translateY = y - (y - translateY) * ratio;

        scale = newScale;
    }

    function handleMouseDown(e: MouseEvent) {
        if (e.button !== 0) return;
        // Allow drag if scaled > minScale OR if we want to allow panning even at fit if image > container?
        // But logic says fit = contain, so image <= container always.
        // So only drag if zoomed.
        if (isZoomed) {
            isDragging = true;
            startX = e.clientX - translateX;
            startY = e.clientY - translateY;
            wasDragged = false;
            e.preventDefault();
        }
    }

    function handleMouseMove(e: MouseEvent) {
        if (isDragging) {
            translateX = e.clientX - startX;
            translateY = e.clientY - startY;
            wasDragged = true;
            e.preventDefault();
        }
    }

    function handleMouseUp() {
        isDragging = false;
    }

    function handleClick(e: MouseEvent) {
        if (wasDragged) {
            e.stopImmediatePropagation();
            e.stopPropagation();
            wasDragged = false;
        } else {
            dispatch("click", e);
        }
    }
</script>

<svelte:window on:mouseup={handleMouseUp} on:mousemove={handleMouseMove} />

<div
    class="w-full h-full overflow-hidden relative select-none {className}"
    bind:clientWidth={containerWidth}
    bind:clientHeight={containerHeight}
    on:wheel={handleWheel}
    on:mousedown={handleMouseDown}
    role="presentation"
>
    <!-- 
        img is absolute. 
        transform-origin top-left (0 0) to make math simple.
        width/height not set (auto) -> native size.
    -->
    {#if displayedSrc}
        {#key displayedSrc}
            <img
                bind:this={imgElement}
                src={displayedSrc}
                {alt}
                on:load={onImageLoad}
                on:error={onImageError}
                class="absolute top-0 left-0 max-w-none max-h-none origin-top-left"
                class:invisible={!isImagePositioned}
                style="transform: translate({translateX}px, {translateY}px) scale({scale}); cursor: {isZoomed ? (isDragging ? 'grabbing' : 'grab') : 'default'} !important;"
                on:click={handleClick}
                on:keydown={() => {}}
                draggable="false"
            />
        {/key}
    {:else if didImageFail}
        <div
            class="image-error absolute inset-0 flex items-center justify-center text-sm text-white/70"
            role="status"
        >
            画像を表示できません
        </div>
    {/if}
</div>

<style>
    :global(html[data-theme="light"]) .image-error { color: rgb(var(--color-text-secondary)); }
</style>
