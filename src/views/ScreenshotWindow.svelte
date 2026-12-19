<script lang="ts">
    import { onMount, tick } from "svelte";
    import type { Screenshot, CollectionElement } from "@/lib/types";
    import {
        commandGetAllScreenshots,
        commandGetAllElements,
        commandDeleteScreenshot,
        commandDeleteScreenshots,
    } from "@/lib/command";
    import { convertFileSrc } from "@tauri-apps/api/core";
    import { getCurrentWindow } from "@tauri-apps/api/window";
    import { stat } from "@tauri-apps/plugin-fs";
    import BrandMark from "@/components/UI/BrandMark.svelte";
    import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
    import ScreenshotGrid from "@/components/ScreenshotWindow/ScreenshotGrid.svelte";
    import GameSelector from "@/components/ScreenshotWindow/GameSelector.svelte";
    import ZoomableImage from "@/components/UI/ZoomableImage.svelte";
    import TitleBar from "@/components/TitleBar.svelte";
    import emblaCarouselSvelte from "embla-carousel-svelte";
    import type { EmblaCarouselType, EmblaOptionsType } from "embla-carousel";
    import { isInsideTopEdgeArea, isNearTopEdge } from "@/lib/edgeDetection";
    import { manageAsyncCleanup } from "@/lib/asyncCleanup";
    import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
    import { showErrorToast } from "@/lib/toast";
    import {
        applyCurrentRequest,
        applyCurrentRequestAndComplete,
        createKeyedSingleFlightLoader,
        createRequestGeneration,
        createTrailingSingleFlightLoader,
        loadSequentialPair,
        resolveViewerIndexAfterDelete,
    } from "@/lib/screenshotWindowAsync";

    let allScreenshots: Screenshot[] = [];
    let allGames: CollectionElement[] = [];

    let viewMode: "grid" | "viewer" = "grid";
    let selectedGameId: number | null = null;

    // For viewer
    let viewerScreenshots: Screenshot[] = [];
    let currentIndex: number = 0;
    let currentScreenshot: Screenshot | null = null;
    let currentFileSize: number | null = null;
    let isZoomed = false;
    let showDeleteConfirm = false;
    let deleteTarget: { mode: "grid" | "viewer"; ids: number[] } | null = null;
    let isFullscreenViewer = false;
    let showFullscreenCursor = false;
    let showFullscreenChrome = false;
    let showFullscreenFilmstrip = false;
    let isHoveringChromeArea = false;
    let isHoveringFilmstripArea = false;
    let fullscreenUiTimer: ReturnType<typeof setTimeout> | null = null;
    let fullscreenFilmstripApi: EmblaCarouselType | null = null;
    const fullscreenChromeHoverHeight = 104;
    const fullscreenFilmstripOptions: EmblaOptionsType = {
        align: "start",
        containScroll: "trimSnaps",
        dragFree: true,
    };
    let currentWindowHandle: Awaited<
        ReturnType<typeof import("@tauri-apps/api/window").getCurrentWindow>
    > | null = null;
    let hasEmittedInitialReady = false;
    let viewerImageReady = false;
    let lastReadyScreenshotId: number | null = null;
    let readyFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let isBootstrapping = true;
    let isDataLoading = true;
    let dataLoadError = "";
    let fileSizeRequestId = 0;
    const fileSizeCache = new Map<number, number | null>();
    let gridScrollContainer: HTMLDivElement | null = null;
    let gridScrollTop = 0;
    let gridViewportHeight = 0;
    let gridContentWidth = 0;
    let gridScrollRaf = 0;
    let isComponentAlive = true;
    const dataRequestGeneration = createRequestGeneration();
    const argsGeneration = createRequestGeneration();

    // Initial args from window creation
    type WindowArgs = {
        game_id: number | null;
        initial_screenshot_id: number | null;
        initial_screenshot: Screenshot | null;
        ack_event: string | null;
    };

    const requestDataLoad = createTrailingSingleFlightLoader((canContinue) =>
        loadSequentialPair(
            commandGetAllScreenshots,
            commandGetAllElements,
            () => isComponentAlive && canContinue(),
        ),
    );

    const fetchData = async (): Promise<Screenshot[]> => {
        const requestGeneration = dataRequestGeneration.begin();
        if (isComponentAlive) {
            isDataLoading = true;
            dataLoadError = "";
        }
        try {
            const [s, g] = await requestDataLoad();
            if (
                isComponentAlive
                && dataRequestGeneration.isCurrent(requestGeneration)
            ) {
                allScreenshots = s;
                if (selectedIds.size && !showDeleteConfirm) {
                    selectedIds = new Set(s.filter((item) =>
                        selectedIds.has(item.id) && (selectedGameId === null || item.gameId === selectedGameId),
                    ).map((item) => item.id));
                }
                allGames = g.sort((a, b) =>
                    a.gamename.localeCompare(b.gamename),
                );
                dataLoadError = "";
            }
            return s;
        } catch (e) {
            if (isComponentAlive) {
                dataLoadError = getFriendlyErrorMessage(
                    e,
                    "スクリーンショットの読み込みに失敗しました",
                );
                reportError("screenshot.data.load", e);
            }
            return [];
        } finally {
            if (
                isComponentAlive
                && dataRequestGeneration.isCurrent(requestGeneration)
            ) {
                isDataLoading = false;
            }
        }
    };

    const retryDataLoad = async () => {
        if (isDataLoading) return;
        await fetchData();
    };

    const groupScreenshotsByGameId = (screenshots: Screenshot[]) => {
        const grouped = new Map<number, Screenshot[]>();
        for (const screenshot of screenshots) {
            const group = grouped.get(screenshot.gameId);
            if (group) {
                group.push(screenshot);
            } else {
                grouped.set(screenshot.gameId, [screenshot]);
            }
        }
        return grouped;
    };

    $: screenshotsByGameId = groupScreenshotsByGameId(allScreenshots);

    // Filter games to only show those that have screenshots
    $: gameIdsWithScreenshots = new Set(screenshotsByGameId.keys());
    $: gamesWithScreenshots = allGames.filter((g) =>
        gameIdsWithScreenshots.has(g.id),
    );

    const handleArgs = (args: WindowArgs, screenshots: Screenshot[]) => {
        if (showDeleteConfirm || isDeleting) return;
        const openImage = args.initial_screenshot || args.initial_screenshot_id;
        if (!openImage && viewMode === "viewer") resetViewerToGrid();
        // Always set the game filter if provided
        if (args.game_id != null && args.game_id !== selectedGameId) {
            handleGameSelect(args.game_id);
        }
        if (selectionMode && openImage) toggleSelectionMode();

        // Fast path: show clicked screenshot immediately.
        if (args.initial_screenshot) {
            viewerScreenshots = [args.initial_screenshot];
            currentIndex = 0;
            viewMode = "viewer";
        }

        // Resolve full list once data is loaded.
        if (args.initial_screenshot_id && screenshots.length > 0) {
            const target = screenshots.find(
                (s) => s.id === args.initial_screenshot_id,
            );

            if (target) {
                const currentFiltered = selectedGameId
                    ? screenshots.filter((s) => s.gameId === selectedGameId)
                    : screenshots;

                viewerScreenshots = currentFiltered;
                const idx = viewerScreenshots.findIndex(
                    (s) => s.id === args.initial_screenshot_id,
                );
                currentIndex = idx >= 0 ? idx : 0;
                viewMode = "viewer";
            }
        } else if (args.initial_screenshot && screenshots.length > 0) {
            const currentFiltered = selectedGameId
                ? screenshots.filter((s) => s.gameId === selectedGameId)
                : screenshots;
            const idx = currentFiltered.findIndex(
                (s) => s.id === args.initial_screenshot!.id,
            );
            if (idx >= 0) {
                viewerScreenshots = currentFiltered;
                currentIndex = idx;
                viewMode = "viewer";
            }
        }
    };


    const emitInitialReady = async () => {
        if (
            !isComponentAlive
            || hasEmittedInitialReady
            || !currentWindowHandle
            || isBootstrapping
        ) return;
        await tick();
        if (
            !isComponentAlive
            || hasEmittedInitialReady
            || !currentWindowHandle
            || isBootstrapping
        ) return;
        await currentWindowHandle.emit("screenshot-window-ready", { ready: true });
        hasEmittedInitialReady = true;
    };

    const observeGridContainer = (node: HTMLDivElement) => {
        gridScrollContainer = node;

        const px = (value: string): number => {
            const parsed = Number.parseFloat(value);
            return Number.isFinite(parsed) ? parsed : 0;
        };

        const updateMeasurements = () => {
            const style = getComputedStyle(node);
            const horizontalPadding =
                px(style.paddingLeft) + px(style.paddingRight);
            const verticalPadding = px(style.paddingTop) + px(style.paddingBottom);

            gridViewportHeight = Math.max(0, node.clientHeight - verticalPadding);
            gridContentWidth = Math.max(0, node.clientWidth - horizontalPadding);
        };

        const flushScroll = () => {
            gridScrollRaf = 0;
            gridScrollTop = node.scrollTop;
        };

        const onScroll = () => {
            if (gridScrollRaf !== 0) return;
            gridScrollRaf = requestAnimationFrame(flushScroll);
        };

        node.addEventListener("scroll", onScroll, { passive: true });
        const resizeObserver = new ResizeObserver(() => {
            updateMeasurements();
        });
        resizeObserver.observe(node);

        updateMeasurements();
        if (gridScrollTop > 0) {
            void tick().then(() => {
                if (gridScrollContainer === node) node.scrollTop = gridScrollTop;
            });
        }

        return {
            destroy() {
                node.removeEventListener("scroll", onScroll);
                resizeObserver.disconnect();
                if (gridScrollRaf !== 0) {
                    cancelAnimationFrame(gridScrollRaf);
                    gridScrollRaf = 0;
                }
                if (gridScrollContainer === node) {
                    gridScrollContainer = null;
                }
            },
        };
    };

    onMount(() => {
        const setup = async () => {
            // Use getCurrentWindow().listen for window-specific events
            const currentWindow = getCurrentWindow();
            let unlisten: (() => void) | null = null;
            currentWindowHandle = currentWindow;
            readyFallbackTimer = setTimeout(() => {
                if (viewMode !== "viewer") {
                    void emitInitialReady();
                }
            }, 2000);

            const cleanup = () => {
                if (readyFallbackTimer) {
                    clearTimeout(readyFallbackTimer);
                    readyFallbackTimer = null;
                }
                if (fullscreenUiTimer) {
                    clearTimeout(fullscreenUiTimer);
                    fullscreenUiTimer = null;
                }
                if (isFullscreenViewer) {
                    void currentWindow
                        .setFullscreen(false)
                        .catch((error) =>
                            reportError("screenshot.fullscreen.cleanup", error),
                        );
                }
                unlisten?.();
            };

            try {
                const initialArgsGeneration = argsGeneration.begin();
                const applyArgsAndEmit = (
                    generation: number,
                    args: WindowArgs,
                    screenshots: Screenshot[],
                ) => applyCurrentRequestAndComplete(
                    () =>
                        isComponentAlive
                        && argsGeneration.isCurrent(generation),
                    () => {
                        handleArgs(args, screenshots);
                        isBootstrapping = false;
                    },
                    tick,
                    () => args.ack_event
                        ? currentWindow.emit(
                            args.ack_event,
                            { applied: true },
                        )
                        : Promise.resolve(),
                );

                unlisten = await currentWindow.listen<WindowArgs>(
                    "screenshot-window-args",
                    async (event) => {
                        const eventArgsGeneration = argsGeneration.begin();
                        let hasAcknowledged = false;
                        if (event.payload.initial_screenshot) {
                            hasAcknowledged = await applyArgsAndEmit(
                                eventArgsGeneration,
                                event.payload,
                                [],
                            );
                        }

                        const freshData = await fetchData();
                        if (hasAcknowledged) {
                            applyCurrentRequest(
                                () =>
                                    isComponentAlive
                                    && argsGeneration.isCurrent(
                                        eventArgsGeneration,
                                    ),
                                () => handleArgs(event.payload, freshData),
                            );
                        } else {
                            await applyArgsAndEmit(
                                eventArgsGeneration,
                                event.payload,
                                freshData,
                            );
                        }
                    },
                );

                // Check for initial args set by backend script injection
                const w = window as any;
                const initialArgs =
                    (w.__INITIAL_SCREENSHOT_ARGS__ as WindowArgs | null) ?? null;
                if (initialArgs) {
                    w.__INITIAL_SCREENSHOT_ARGS__ = null;
                    applyCurrentRequest(
                        () =>
                            isComponentAlive
                            && argsGeneration.isCurrent(initialArgsGeneration),
                        () => {
                            handleArgs(initialArgs, []);
                            if (initialArgs.initial_screenshot) {
                                isBootstrapping = false;
                            }
                        },
                    );
                }

                const freshScreenshots = await fetchData();
                if (
                    initialArgs
                    && isComponentAlive
                    && argsGeneration.isCurrent(initialArgsGeneration)
                ) {
                    handleArgs(initialArgs, freshScreenshots);
                }

                if (
                    isComponentAlive
                    && argsGeneration.isCurrent(initialArgsGeneration)
                ) {
                    isBootstrapping = false;
                }
                return cleanup;
            } catch (error) {
                isBootstrapping = false;
                cleanup();
                throw error;
            }
        };

        const disposeSetup = manageAsyncCleanup(
            setup(),
            (error) => reportError("screenshot.window.setup", error),
        );
        return () => {
            isComponentAlive = false;
            dataRequestGeneration.invalidate();
            argsGeneration.invalidate();
            requestDataLoad.dispose();
            fileSizeRequestId += 1;
            disposeSetup();
        };
    });

    $: {
        const currentId = currentScreenshot?.id ?? null;
        if (currentId !== lastReadyScreenshotId) {
            lastReadyScreenshotId = currentId;
            viewerImageReady = false;
        }
    }

    $: if (!hasEmittedInitialReady && currentWindowHandle && !isBootstrapping) {
        if (viewMode !== "viewer") {
            void emitInitialReady();
        } else if (currentScreenshot && viewerImageReady) {
            void emitInitialReady();
        }
    }

    $: filteredScreenshots = selectedGameId !== null
        ? screenshotsByGameId.get(selectedGameId) ?? []
        : allScreenshots;

    $: {
        const validIds = new Set(allScreenshots.map((s) => s.id));
        for (const id of fileSizeCache.keys()) {
            if (!validIds.has(id)) {
                fileSizeCache.delete(id);
            }
        }
    }

    // Update currentScreenshot when index or screenshots change
    $: {
        if (viewerScreenshots.length > 0) {
            if (currentIndex >= viewerScreenshots.length)
                currentIndex = viewerScreenshots.length - 1;
            if (currentIndex < 0) currentIndex = 0;
            currentScreenshot = viewerScreenshots[currentIndex];
        } else if (viewMode === "viewer") {
            resetViewerToGrid();
        }
    }

    const requestFileSize = createKeyedSingleFlightLoader(
        async (filename: string) => {
            try {
                return (await stat(filename)).size;
            } catch {
                return null;
            }
        },
    );

    $: if (currentScreenshot) {
        const cached = fileSizeCache.get(currentScreenshot.id);
        if (cached !== undefined) {
            currentFileSize = cached;
        } else {
            currentFileSize = null;
            const requestId = ++fileSizeRequestId;
            const screenshotId = currentScreenshot.id;
            const filename = currentScreenshot.filename;
            requestFileSize(filename)
                .then((size) => {
                    if (!isComponentAlive) {
                        return;
                    }
                    fileSizeCache.set(screenshotId, size);
                    if (
                        requestId === fileSizeRequestId
                        && currentScreenshot?.id === screenshotId
                    ) {
                        currentFileSize = size;
                    }
                });
        }
    } else {
        currentFileSize = null;
    }

    const enterViewer = (targetScreenshot: Screenshot) => {
        if (showDeleteConfirm || isDeleting) return;
        if (gridScrollContainer) gridScrollTop = gridScrollContainer.scrollTop;
        viewerScreenshots = filteredScreenshots;
        const idx = viewerScreenshots.findIndex(
            (s) => s.id === targetScreenshot.id,
        );
        currentIndex = idx >= 0 ? idx : 0;
        viewMode = "viewer";
    };

    const backToGrid = () => {
        if (showDeleteConfirm || isDeleting) return;
        resetViewerToGrid();
    };

    const resetViewerToGrid = () => {
        if (isFullscreenViewer) {
            void setFullscreenViewer(false);
        }
        viewMode = "grid";
        isZoomed = false;
    };

    const handleViewerImageReady = () => {
        viewerImageReady = true;
    };

    const scheduleFullscreenUiHide = () => {
        if (fullscreenUiTimer) {
            clearTimeout(fullscreenUiTimer);
            fullscreenUiTimer = null;
        }
        if (!isFullscreenViewer) return;
        fullscreenUiTimer = setTimeout(() => {
            showFullscreenCursor = false;
            if (!isHoveringChromeArea) {
                showFullscreenChrome = false;
            }
            if (!isHoveringFilmstripArea) {
                showFullscreenFilmstrip = false;
            }
            fullscreenUiTimer = null;
        }, 1600);
    };

    const hideFullscreenUi = () => {
        if (fullscreenUiTimer) {
            clearTimeout(fullscreenUiTimer);
            fullscreenUiTimer = null;
        }
        showFullscreenCursor = false;
        showFullscreenChrome = false;
        showFullscreenFilmstrip = false;
    };

    const handleChromeMouseLeave = (e: MouseEvent) => {
        if (e.buttons === 1) return;
        if (isInsideTopEdgeArea(e.clientY, fullscreenChromeHoverHeight)) return;
        isHoveringChromeArea = false;
        hideFullscreenUi();
    };

    const handleFilmstripMouseLeave = (e: MouseEvent) => {
        if (e.buttons === 1) return; // ドラッグ中なら無視する
        if (e.clientY >= window.innerHeight - 130) return; // エリア内（130px以内）なら無視する
        isHoveringFilmstripArea = false;
        hideFullscreenUi();
    };

    const revealFullscreenUi = () => {
        showFullscreenCursor = true;
        scheduleFullscreenUiHide();
    };

    const handleMouseMove = (e: MouseEvent) => {
        if (!isFullscreenViewer) return;
        revealFullscreenUi();

        // ドラッグ中（e.buttons === 1）なら、ストリップの再初期化（reInit）によるフリーズを防ぐため、トリガー処理を完全にスキップする
        if (e.buttons === 1) return;

        const isInsideChromeArea = isInsideTopEdgeArea(
            e.clientY,
            fullscreenChromeHoverHeight,
        );

        if (showFullscreenChrome && !isInsideChromeArea) {
            isHoveringChromeArea = false;
            showFullscreenChrome = false;
        }

        if (
            isNearTopEdge(e.clientY, 5) ||
            (showFullscreenChrome && isInsideChromeArea)
        ) {
            revealFullscreenChrome();
        }
    };

    const revealFullscreenChrome = () => {
        showFullscreenCursor = true;
        showFullscreenChrome = true;
        showFullscreenFilmstrip = false;
        isHoveringChromeArea = true;
        scheduleFullscreenUiHide();
    };

    const revealFullscreenFilmstrip = () => {
        showFullscreenCursor = true;
        showFullscreenFilmstrip = true;
        showFullscreenChrome = false;
        isHoveringFilmstripArea = true;
        scheduleFullscreenUiHide();
        fullscreenFilmstripApi?.reInit();
    };

    const setFullscreenViewer = async (nextState: boolean) => {
        if (isFullscreenViewer === nextState) return;
        try {
            await currentWindowHandle?.setFullscreen(nextState);
            isFullscreenViewer = nextState;
            showFullscreenCursor = nextState;
            showFullscreenChrome = false;
            showFullscreenFilmstrip = false;
            if (nextState) {
                scheduleFullscreenUiHide();
            } else if (fullscreenUiTimer) {
                clearTimeout(fullscreenUiTimer);
                fullscreenUiTimer = null;
            }
        } catch (e) {
            console.error("Failed to toggle screenshot fullscreen", e);
        }
    };

    const toggleFullscreenViewer = () => {
        if (showDeleteConfirm || isDeleting) return;
        void setFullscreenViewer(!isFullscreenViewer);
    };

    const handleViewerBackdropClick = () => {
        if (isFullscreenViewer) {
            scheduleFullscreenUiHide();
            return;
        }
        backToGrid();
    };

    let list = false;
    let grid: ScreenshotGrid | null = null;
    const switchLayout = async (toList: boolean) => {
        if (showDeleteConfirm || isDeleting || list === toList) return;
        const container = gridScrollContainer;
        const index = grid?.anchorIndex(container?.scrollTop ?? 0) ?? 0;
        list = toList;
        await tick();
        if (container && container === gridScrollContainer && grid) {
            container.scrollTop = grid.offsetFor(index);
            gridScrollTop = container.scrollTop;
        }
    };

    const handleGameSelect = (id: number | null) => {
        if (showDeleteConfirm || isDeleting) return;
        if (id !== selectedGameId) selectedIds = new Set();
        selectedGameId = id;
        viewMode = "grid";
        if (gridScrollContainer) {
            gridScrollContainer.scrollTop = 0;
        }
        gridScrollTop = 0;
    };

    $: gamesById = new Map(allGames.map((g) => [g.id, g]));

    $: currentGame = currentScreenshot
        ? (gamesById.get(currentScreenshot.gameId) ?? null)
        : null;

    $: currentGameName = currentGame?.gamename || null;

    $: currentGameIcon = currentGame?.icon
        ? convertFileSrc(currentGame.icon)
        : null;

    $: currentScreenshotSrc = currentScreenshot
        ? convertFileSrc(currentScreenshot.filename)
        : null;

    $: currentScreenshotCreatedAtText = currentScreenshot
        ? new Date(currentScreenshot.createdAt).toLocaleString("ja-JP")
        : null;

    // Viewer navigation
    const next = () => {
        if (showDeleteConfirm || isDeleting) return;
        currentIndex = (currentIndex + 1) % viewerScreenshots.length;
    };

    const prev = () => {
        if (showDeleteConfirm || isDeleting) return;
        currentIndex =
            (currentIndex - 1 + viewerScreenshots.length) %
            viewerScreenshots.length;
    };

    const viewerSteps = [
        { icon: "previous", label: "前の画像", go: prev },
        { icon: "next", label: "次の画像", go: next },
    ] as const;

    const keepFullscreenFilmstripIndexVisible = (index: number) => {
        if (!fullscreenFilmstripApi) return;
        const root = fullscreenFilmstripApi.rootNode();
        const slide = fullscreenFilmstripApi.slideNodes()[index];
        if (!root || !slide) return;

        const rootRect = root.getBoundingClientRect();
        const slideRect = slide.getBoundingClientRect();
        const overflowLeft = rootRect.left - slideRect.left;
        const overflowRight = slideRect.right - rootRect.right;
        const rawDistance =
            overflowLeft > 0
                ? overflowLeft
                : overflowRight > 0
                    ? -overflowRight
                    : 0;

        if (Math.abs(rawDistance) < 1) return;

        const engine = fullscreenFilmstripApi.internalEngine();
        const currentTarget = engine.target.get();
        const nextTarget = engine.limit.constrain(currentTarget + rawDistance);
        const distance = nextTarget - currentTarget;
        if (Math.abs(distance) < 1) return;

        engine.scrollBody.useDuration(0).useBaseFriction();
        engine.scrollTo.distance(distance, false);
    };

    const selectViewerIndex = async (index: number) => {
        if (showDeleteConfirm || isDeleting) return;
        currentIndex = index;
        if (isFullscreenViewer) {
            revealFullscreenFilmstrip();
            await tick();
            keepFullscreenFilmstripIndexVisible(index);
        }
    };

    const horizontalWheelScroll = (node: HTMLElement) => {
        const handleWheel = (event: WheelEvent) => {
            event.preventDefault();
            event.stopPropagation();
            const delta = event.deltaX || event.deltaY;
            if (delta > 0) {
                fullscreenFilmstripApi?.scrollNext();
            } else if (delta < 0) {
                fullscreenFilmstripApi?.scrollPrev();
            }
            revealFullscreenFilmstrip();
        };

        node.addEventListener("wheel", handleWheel, { passive: false });

        return {
            destroy() {
                node.removeEventListener("wheel", handleWheel);
            },
        };
    };

    const handleFullscreenFilmstripInit = (
        event: CustomEvent<EmblaCarouselType>,
    ) => {
        fullscreenFilmstripApi = event.detail;
        void tick().then(() => keepFullscreenFilmstripIndexVisible(currentIndex));
    };

    const handleKeydown = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.isComposing) return;
        if (showDeleteConfirm || isDeleting) {
            if (e.key === "Escape") {
                e.preventDefault();
                cancelDelete();
            } else if (e.key === "Tab") {
                e.preventDefault();
                const [cancel, confirm] = deleteDialog.querySelectorAll<HTMLButtonElement>("button:enabled");
                const next = document.activeElement === cancel ? confirm : cancel;
                next?.focus();
            }
            return;
        }
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (viewMode !== "viewer") {
            if (e.key === "Escape" && selectionMode) toggleSelectionMode();
            return;
        }
        if (e.key === "Escape") {
            if (isFullscreenViewer) {
                void setFullscreenViewer(false);
            } else {
                backToGrid();
            }
        }
        if (e.key === "ArrowRight") next();
        if (e.key === "ArrowLeft") prev();
        if (e.key.toLowerCase() === "f") toggleFullscreenViewer();
    };

    // Selection Mode
    let selectionMode = false;
    let selectedIds: Set<number> = new Set();

    const toggleSelectionMode = () => {
        if (showDeleteConfirm || isDeleting) return;
        selectionMode = !selectionMode;
        if (!selectionMode) {
            selectedIds.clear();
            selectedIds = selectedIds;
        }
    };

    const handleToggleSelection = (id: number) => {
        if (showDeleteConfirm || isDeleting) return;
        if (selectedIds.has(id)) {
            selectedIds.delete(id);
        } else {
            selectedIds.add(id);
        }
        selectedIds = selectedIds;
    };

    // Delete functionality
    let deleteDialog: HTMLDivElement;
    const focusDeleteDialog = (node: HTMLDivElement) => {
        const trigger = document.activeElement;
        node.querySelector("button")?.focus();
        return {
            destroy() {
                if (trigger instanceof HTMLElement && trigger.isConnected) {
                    trigger.focus({ preventScroll: true });
                }
            },
        };
    };

    const confirmDelete = () => {
        if (showDeleteConfirm || isDeleting) return;
        const ids = viewMode === "grid" && selectionMode
            ? filteredScreenshots.filter((s) => selectedIds.has(s.id)).map((s) => s.id)
            : currentScreenshot && viewMode === "viewer"
                ? [currentScreenshot.id]
                : [];
        if (ids.length === 0) return;
        deleteTarget = { mode: viewMode, ids };
        deleteError = "";
        showDeleteConfirm = true;
    };

    const cancelDelete = () => {
        if (isDeleting) return;
        showDeleteConfirm = false;
        deleteTarget = null;
        deleteError = "";
    };

    let isDeleting = false;
    let deleteError = "";

    const handleDelete = async () => {
        if (isDeleting || !deleteTarget) return;
        const target = deleteTarget;
        isDeleting = true;
        deleteError = "";

        try {
            if (target.mode === "grid") {
                const idsToDelete = target.ids;
                if (idsToDelete.length === 0) return;
                await commandDeleteScreenshots(idsToDelete);
                if (!isComponentAlive) return;
                const deletedIdsSet = new Set(idsToDelete);
                allScreenshots = allScreenshots.filter(
                    (s) => !deletedIdsSet.has(s.id),
                );
                for (const id of deletedIdsSet) {
                    fileSizeCache.delete(id);
                }
                selectedIds.clear();
                selectedIds = selectedIds;
                selectionMode = false;
            } else {
                const screenshotId = target.ids[0];
                const deletedIndex = viewerScreenshots.findIndex(
                    (screenshot) => screenshot.id === screenshotId,
                );
                await commandDeleteScreenshot(screenshotId);
                if (!isComponentAlive) return;
                const visibleScreenshotId = currentScreenshot?.id;
                fileSizeCache.delete(screenshotId);
                viewerScreenshots = viewerScreenshots.filter(
                    (s) => s.id !== screenshotId,
                );
                allScreenshots = allScreenshots.filter(
                    (s) => s.id !== screenshotId,
                );
                if (viewerScreenshots.length === 0) {
                    resetViewerToGrid();
                } else {
                    currentIndex = resolveViewerIndexAfterDelete(
                        viewerScreenshots.map((screenshot) => screenshot.id),
                        currentIndex,
                        deletedIndex,
                        screenshotId,
                        visibleScreenshotId,
                    );
                }
            }
            showDeleteConfirm = false;
            deleteTarget = null;
        } catch (e) {
            reportError("screenshot.delete", e);
            if (target.mode === "grid") {
                const generation = dataRequestGeneration.begin();
                try {
                    const screenshots = await commandGetAllScreenshots();
                    if (isComponentAlive && dataRequestGeneration.isCurrent(generation)) {
                        allScreenshots = screenshots;
                        const remainingIds = new Set(screenshots.map((s) => s.id));
                        selectedIds = new Set(target.ids.filter((id) => remainingIds.has(id)));
                        if (selectedIds.size > 0) {
                            deleteTarget = { mode: "grid", ids: [...selectedIds] };
                        } else {
                            showDeleteConfirm = false;
                            deleteTarget = null;
                            selectionMode = false;
                        }
                    }
                } catch (reloadError) {
                    reportError("screenshot.delete.reload", reloadError);
                } finally {
                    if (isComponentAlive && dataRequestGeneration.isCurrent(generation)) {
                        isDataLoading = false;
                    }
                }
            }
            deleteError = getFriendlyErrorMessage(
                e,
                "スクリーンショットの削除に失敗しました",
            );
            showErrorToast(deleteError);
        } finally {
            isDeleting = false;
        }
    };

    // Format file size
    const formatFileSize = (bytes: number): string => {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    $: fullscreenFilmstripScreenshots = viewerScreenshots.map((screenshot) => ({
        screenshot,
        src: convertFileSrc(screenshot.thumbnailFilename ?? screenshot.filename),
    }));

    $: if (fullscreenFilmstripApi && showFullscreenFilmstrip) {
        fullscreenFilmstripApi.reInit();
        void tick().then(() => keepFullscreenFilmstripIndexVisible(currentIndex));
    }
</script>

<svelte:window on:keydown={handleKeydown} />

<div
    class="screenshot-window desktop-shell h-screen w-screen bg-bg-primary text-text-primary flex flex-col overflow-hidden"
>
    {#if isBootstrapping}
        <TitleBar variant="screenshot" heightClass="h-12" />
        <div class="flex-1 min-h-0 bg-bg-primary" />
    {:else if viewMode === "viewer" && currentScreenshot}
        {#if !isFullscreenViewer}
            <TitleBar variant="screenshot" heightClass="h-12">
                <div slot="left" class="flex items-center pl-1 pr-4 shrink-0">
                    <button
                        class="screenshot-back"
                        on:click={backToGrid}
                    >
                        <LibraryIcon name="back" size={16} />
                        <span>戻る</span>
                    </button>
                </div>
                <div slot="center" class="flex items-center space-x-2 pointer-events-none">
                    {#if currentGameIcon}
                        <img
                            src={currentGameIcon}
                            alt=""
                            class="w-5 h-5 rounded object-cover"
                        />
                    {:else}
                        <LibraryIcon name="image" />
                    {/if}
                    <span class="screenshot-game-name text-sm text-text-primary truncate"
                        >{currentGameName || "すべてのメディア"}</span
                    >
                </div>
            </TitleBar>
        {/if}


        <!-- Image Content -->
        <div
            class="viewer-stage flex-1 min-h-0 relative bg-black flex items-center justify-center"
            style="cursor: default !important;"
            class:fullscreen-viewer-stage={isFullscreenViewer}
            class:fullscreen-cursor-hidden={isFullscreenViewer && !showFullscreenCursor && !showFullscreenChrome && !showFullscreenFilmstrip}
            on:click|self={handleViewerBackdropClick}
            on:mousemove={handleMouseMove}
            role="button"
            tabindex="0"
            on:keydown|self={(e) => {
                if (!e.isComposing && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    handleViewerBackdropClick();
                }
            }}
        >
            {#if isFullscreenViewer}
                <div
                    class="absolute inset-x-0 top-0 z-60 h-28"
                    style={`height: ${fullscreenChromeHoverHeight}px;`}
                    on:mouseleave={handleChromeMouseLeave}
                >
                    <button
                        type="button"
                        class="screenshot-fullscreen-exit absolute left-1/2 top-0 inline-flex h-12 w-12 -translate-x-1/2 items-center justify-center rounded-full bg-black/70 text-white/90 shadow-2xl ring-1 ring-white/15 backdrop-blur transition-all duration-200 ease-out hover:bg-black/85 hover:text-white"
                        class:translate-y-12={showFullscreenChrome}
                        class:-translate-y-20={!showFullscreenChrome}
                        aria-label="全画面を解除"
                        on:click|stopPropagation={() => void setFullscreenViewer(false)}
                    >
                        <LibraryIcon name="close" size={21} />
                    </button>
                </div>
            {/if}

            <!-- Navigation arrows -->
            {#each viewerSteps as step}
                <button
                    type="button"
                    class="viewer-step"
                    class:step-next={step.icon === "next"}
                    class:!hidden={isZoomed || viewerScreenshots.length <= 1}
                    aria-label={step.label}
                    on:click|stopPropagation={step.go}
                >
                    <span><LibraryIcon name={step.icon} size={24} /></span>
                </button>
            {/each}

            <ZoomableImage
                bind:isZoomed
                src={currentScreenshotSrc ?? convertFileSrc(currentScreenshot.filename)}
                alt={currentScreenshot.filename}
                class="max-w-full max-h-full"
                on:ready={handleViewerImageReady}
            />

            {#if isFullscreenViewer && viewerScreenshots.length > 1}
                <div
                    class="absolute inset-x-0 bottom-0 z-50 px-4 pb-4 pt-10"
                    on:mouseenter={revealFullscreenFilmstrip}
                    on:mouseleave={handleFilmstripMouseLeave}
                >
                    <div
                        class="screenshot-filmstrip mx-auto max-w-[min(92vw,1200px)] overflow-hidden rounded-xl bg-black/55 p-2 shadow-2xl ring-1 ring-white/10 backdrop-blur transition-all duration-200 cursor-grab active:cursor-grabbing"
                        class:translate-y-0={showFullscreenFilmstrip}
                        class:opacity-100={showFullscreenFilmstrip}
                        class:translate-y-28={!showFullscreenFilmstrip}
                        class:opacity-0={!showFullscreenFilmstrip}
                        use:horizontalWheelScroll
                        use:emblaCarouselSvelte={{ options: fullscreenFilmstripOptions, plugins: [] }}
                        on:emblaInit={handleFullscreenFilmstripInit}
                    >
                        <div class="flex gap-2">
                            {#each fullscreenFilmstripScreenshots as item, index (item.screenshot.id)}
                                <button
                                    type="button"
                                    class="h-16 w-28 shrink-0 overflow-hidden rounded border bg-bg-secondary transition-all {index === currentIndex ? 'border-white opacity-100' : 'border-white/20 opacity-60 hover:opacity-100'}"
                                    aria-label={`${index + 1}枚目を表示`}
                                    aria-current={index === currentIndex ? "true" : undefined}
                                    on:click|stopPropagation={() => selectViewerIndex(index)}
                                >
                                    <img
                                        src={item.src}
                                        alt=""
                                        class="h-full w-full object-cover"
                                        loading="lazy"
                                        decoding="async"
                                    />
                                </button>
                            {/each}
                        </div>
                    </div>
                </div>
            {/if}
        </div>

        <!-- Bottom Bar -->
        {#if !isFullscreenViewer}
            <div
                class="screenshot-viewer-footer h-12 flex items-center px-4 shrink-0 bg-bg-secondary border-t border-border-primary justify-between z-10"
                class:opacity-0={isZoomed}
                class:pointer-events-none={isZoomed}
            >
                <div class="shot-metadata">
                    <span class="shot-position" aria-live="polite">{currentIndex + 1} / {viewerScreenshots.length}</span>
                    <span class="shot-date">
                        <LibraryIcon name="calendar" size={16} />
                        <span class="sr-only">撮影</span>{currentScreenshotCreatedAtText}
                    </span>
                    {#if currentFileSize !== null && currentFileSize > 0}
                        <span class="file-size">{formatFileSize(currentFileSize)}</span>
                    {/if}
                </div>

                <div class="viewer-actions">
                    <button type="button" on:click={toggleFullscreenViewer} aria-label="全画面" title="全画面 (F)">
                        <LibraryIcon name="expand" />
                    </button>
                    <button type="button" on:click={confirmDelete} aria-label="削除" title="削除">
                        <LibraryIcon name="trash" />
                    </button>
                </div>
            </div>
        {/if}
    {:else}
        <!-- Grid Mode -->
        <TitleBar variant="screenshot" heightClass="h-12">
            <h1 slot="left" class="gallery-brand"><BrandMark />スクリーンショット</h1>
        </TitleBar>

        <div class="gallery-toolbar">
            <div class="gallery-filter">
                <GameSelector
                    games={gamesWithScreenshots}
                    {selectedGameId}
                    selectedGameName={selectedGameId === null ? "すべてのゲーム" : gamesById.get(selectedGameId)?.gamename ?? "作品名不明"}
                    on:select={(e) => handleGameSelect(e.detail)}
                />
                <span class="shot-count" aria-live="polite">{filteredScreenshots.length}枚</span>
            </div>

            <div class="gallery-actions">
                {#if selectionMode}
                    <button on:click={toggleSelectionMode}>キャンセル</button>
                    <button class="delete-selection" on:click={confirmDelete} disabled={selectedIds.size === 0}>
                        <LibraryIcon name="trash" size={16} />削除 ({selectedIds.size}件)
                    </button>
                {:else}
                    <button class="select-shots" on:click={toggleSelectionMode} title="一括編集" disabled={!filteredScreenshots.length}>
                        <LibraryIcon name="edit" />選択
                    </button>
                {/if}
                <div class="gallery-modes" role="group" aria-label="表示形式">
                    <button aria-pressed={!list} aria-label="グリッドで表示" title="グリッドで表示" on:click={() => switchLayout(false)}>
                        <LibraryIcon name="grid" />
                    </button>
                    <button aria-pressed={list} aria-label="リストで表示" title="リストで表示" on:click={() => switchLayout(true)}>
                        <LibraryIcon name="list" />
                    </button>
                </div>
            </div>
        </div>

        <!-- Content -->
        <div class="flex-1 min-h-0 relative">
            <div
                class="h-full w-full overflow-y-auto custom-scrollbar"
                use:observeGridContainer
            >
                {#if dataLoadError && allScreenshots.length === 0}
                    <div
                        class="flex h-full items-center justify-center px-6"
                        role="alert"
                    >
                        <div class="max-w-md rounded-lg border border-accent-error/50 bg-accent-error/10 p-6 text-center">
                            <div class="i-material-symbols-error-outline-rounded mx-auto mb-3 h-10 w-10 text-accent-error" />
                            <p class="text-body text-text-primary">{dataLoadError}</p>
                            <button
                                type="button"
                                class="mt-4 rounded bg-accent-accent px-4 py-2 text-body2 font-medium text-white hover:bg-accent-accent/80 disabled:cursor-not-allowed disabled:opacity-50"
                                on:click={() => void retryDataLoad()}
                                disabled={isDataLoading}
                            >
                                {isDataLoading ? "読み込み中…" : "再読み込み"}
                            </button>
                        </div>
                    </div>
                {:else if isDataLoading && allScreenshots.length === 0}
                    <div
                        class="flex h-full items-center justify-center text-text-secondary"
                        role="status"
                    >
                        スクリーンショットを読み込み中…
                    </div>
                {:else}
                    {#if dataLoadError}
                        <div
                            class="mb-4 flex items-center justify-between gap-3 rounded-lg border border-accent-error/50 bg-accent-error/10 px-4 py-3 text-body2 text-accent-error"
                            role="alert"
                        >
                            <span>{dataLoadError}</span>
                            <button
                                type="button"
                                class="shrink-0 rounded border border-accent-error/50 px-3 py-1 text-body3 hover:bg-accent-error/10 disabled:opacity-50"
                                on:click={() => void retryDataLoad()}
                                disabled={isDataLoading}
                            >
                                再読み込み
                            </button>
                        </div>
                    {/if}
                    <ScreenshotGrid
                        bind:this={grid}
                        {list}
                        {gamesById}
                        screenshots={filteredScreenshots}
                        filtered={selectedGameId !== null}
                        {selectionMode}
                        {selectedIds}
                        scrollTop={gridScrollTop}
                        viewportHeight={gridViewportHeight}
                        contentWidth={gridContentWidth}
                        on:clearFilter={() => handleGameSelect(null)}
                        on:clickScreenshot={(e) => enterViewer(e.detail)}
                        on:toggleSelection={(e) => handleToggleSelection(e.detail)}
                    />
                {/if}
            </div>
        </div>
    {/if}

    <!-- Delete Confirmation Dialog -->
    {#if showDeleteConfirm}
        <div
            class="delete-backdrop fixed inset-0 z-[60] flex items-center justify-center"
            bind:this={deleteDialog}
            use:focusDeleteDialog
            on:click|self={cancelDelete}
            on:keydown={handleKeydown}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-title"
            aria-describedby="delete-description"
            tabindex="-1"
        >
            <div class="delete-panel">
                <h3 id="delete-title">
                    <LibraryIcon name="trash" size={19} />
                    {#if deleteTarget?.mode === "grid"}
                        選択した{deleteTarget.ids.length}件を削除しますか？
                    {:else}
                        この画像を削除しますか？
                    {/if}
                </h3>
                {#if deleteTarget?.mode === "viewer" && currentScreenshot?.id === deleteTarget.ids[0] && currentScreenshot}
                    <div class="delete-preview">
                        <img src={currentScreenshotSrc ?? convertFileSrc(currentScreenshot.filename)} alt="" />
                        <div>
                            <strong>{currentGameName || "スクリーンショット"}</strong>
                            <span>{currentScreenshotCreatedAtText}</span>
                        </div>
                    </div>
                {/if}
                <p id="delete-description">削除したスクリーンショットは元に戻せません。</p>
                <div class="delete-actions">
                    <button
                        type="button"
                        on:click={cancelDelete}
                        disabled={isDeleting}
                    >
                        キャンセル
                    </button>
                    <button
                        type="button"
                        on:click={handleDelete}
                        disabled={isDeleting}
                    >
                        {isDeleting ? "削除中…" : "削除"}
                    </button>
                </div>
                {#if deleteError}
                    <div class="mt-3 rounded border border-accent-error/50 bg-accent-error/10 p-3 text-body2 text-accent-error" role="alert">
                        {deleteError}
                    </div>
                {/if}
            </div>
        </div>
    {/if}
</div>

<style>
    .screenshot-window {
        --gallery-inset: clamp(16px, 2.3vw, 42px);
        --gallery-button: rgb(var(--color-bg-tertiary));
    }
    .delete-backdrop { padding: 16px; background: #06091499; }
    :global(html[data-theme="light"]) .delete-backdrop { background: #10234455; }
    .delete-panel {
        width: min(410px, 100%); max-height: 100%; overflow: auto; overscroll-behavior: contain;
        padding: clamp(16px, 3vw, 24px);
        border-radius: 12px; background: rgb(var(--color-bg-secondary)); border: 1px solid var(--color-border-primary);
        box-shadow: 0 16px 56px #02050c3d, 0 2px 8px #02050c24;
    }
    @media (prefers-reduced-motion: no-preference) {
        .delete-panel { animation: reveal-delete 140ms ease-out; }
    }
    @keyframes reveal-delete { from { opacity: 0; transform: translateY(5px); } }
    .delete-panel h3 :global(svg) { color: rgb(var(--color-accent-error)); }
    .delete-panel h3 { display: flex; align-items: center; gap: 9px; font-size: 17px; font-weight: 650; line-height: 1.5; }
    .delete-preview { display: flex; align-items: center; gap: 12px; padding: 16px 0 4px; }
    .delete-preview img { width: 84px; height: 56px; object-fit: cover; border-radius: 7px; }
    .delete-preview div { min-width: 0; font-size: 13px; }
    .delete-preview strong { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .delete-preview span { display: block; margin-top: 4px; color: rgb(var(--color-text-tertiary)); }
    #delete-description { margin: 12px 0 22px; line-height: 1.6; color: rgb(var(--color-text-secondary)); font-size: 13px; }
    .delete-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
    .delete-actions button {
        min-width: 84px; min-height: 36px; border-radius: 7px; padding-inline: 16px;
        background: var(--gallery-button); color: inherit; font-size: 13px; font-weight: 600;
        transition: background-color 120ms;
    }
    .delete-actions button:hover { background: rgb(var(--color-bg-button-hover)); }
    .delete-actions button:last-child { background: #bd2c41; color: white; }
    .delete-actions button:last-child:hover { background: #a12133; }
    .delete-actions button:disabled { opacity: .6; }
    .gallery-brand {
        display: flex;
        align-items: center;
        gap: 9px;
        padding-inline: 12px;
        font-size: 15px;
        font-weight: 650;
        white-space: nowrap;
    }
    .gallery-brand :global(svg) { color: var(--highlight); font-size: 23px; }
    .gallery-toolbar, .gallery-actions, .gallery-modes, .gallery-filter {
        display: flex;
        align-items: center;
        flex: none;
    }
    .gallery-toolbar {
        justify-content: space-between;
        gap: 12px;
        padding: clamp(16px, 2vw, 28px) var(--gallery-inset) 18px;
    }
    .gallery-filter { flex: 1 1 0; min-width: 0; gap: 4px; margin-left: -7px; }
    .shot-count {
        color: rgb(var(--color-text-tertiary));
        font-size: 13px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }
    .gallery-actions { gap: 6px; }
    .gallery-actions button, .screenshot-viewer-footer button {
        display: inline-flex;
        gap: 6px;
        height: 34px;
        padding: 0 10px;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: rgb(var(--color-text-secondary));
        font-size: 13px;
        font-weight: 550;
        white-space: nowrap;
        transition: color 120ms ease, background-color 120ms ease;
    }
    .gallery-actions button:hover:not(:disabled), .screenshot-back:hover, .screenshot-viewer-footer button:hover {
        background: var(--gallery-button);
        color: rgb(var(--color-text-primary));
    }
    .gallery-actions button:disabled { opacity: .55; cursor: not-allowed; }
    .gallery-actions .select-shots, .gallery-actions .delete-selection:disabled {
        border: 1px solid var(--color-border-primary);
        border-radius: 8px;
        background: rgb(var(--color-bg-secondary));
        padding-inline: 12px;
    }
    .gallery-actions .delete-selection:enabled { background: #b72d40; color: white; }
    .gallery-actions .delete-selection:hover:not(:disabled) { background: #a32433; color: white; }
    .gallery-modes { padding: 3px; gap: 2px; background: var(--gallery-button); border-radius: 9px; margin-left: 6px; }
    .gallery-modes button { width: 36px; height: 30px; border-radius: 6px; padding: 0; }
    .gallery-modes button[aria-pressed="true"], .gallery-modes button[aria-pressed="true"]:hover:not(:disabled) {
        background: rgb(var(--color-bg-secondary));
        color: var(--highlight);
        box-shadow: 0 1px 3px #0002;
    }
    .custom-scrollbar {
        padding: 2px var(--gallery-inset) var(--gallery-inset);
        overscroll-behavior: contain;
        scrollbar-gutter: stable;
    }
    .screenshot-window :global(.screenshot-card:focus-visible) { outline-offset: -2px; }
    .screenshot-back, .viewer-actions, .shot-metadata, .shot-date {
        display: flex;
        align-items: center;
    }
    .screenshot-back {
        background: transparent;
        gap: 6px;
        padding: 0 10px;
        height: 32px;
        font-size: 13px;
        font-weight: 550;
        border-radius: 7px;
        color: rgb(var(--color-text-secondary));
    }
    .screenshot-game-name { max-width: min(780px, max(0px, 100vw - 308px)); font-weight: 600; }
    .screenshot-viewer-footer { font-variant-numeric: tabular-nums; }
    .shot-metadata {
        gap: 14px;
        font-size: 13px;
        color: rgb(var(--color-text-secondary));
    }
    .shot-position {
        padding: 4px 10px;
        border-radius: 6px;
        background: var(--gallery-button);
        color: rgb(var(--color-text-primary));
        font-weight: 600;
    }
    .shot-date { gap: 7px; }
    .shot-date :global(svg), .file-size { color: rgb(var(--color-text-tertiary)); }
    .file-size { padding-left: 14px; border-left: 1px solid var(--color-border-primary); }
    .viewer-actions { gap: 6px; }
    .screenshot-viewer-footer button { width: 34px; padding: 0; }
    .screenshot-viewer-footer button:last-child:hover {
        color: rgb(var(--color-accent-error));
        background: rgba(var(--color-accent-error), .1);
    }
    .viewer-step {
        position: absolute;
        z-index: 40;
        inset: 0 auto 0 0;
        display: grid;
        place-items: center;
        width: min(108px, 20vw);
        cursor: pointer;
        background: transparent;
    }
    .step-next { left: auto; right: 0; }
    .viewer-step span {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: rgba(var(--color-bg-secondary), .94);
        color: rgb(var(--color-text-primary));
        border: 1px solid var(--color-border-primary);
        box-shadow: 0 2px 10px #0002;
        opacity: 0;
    }
    .viewer-step:is(:hover, :focus-visible) span { opacity: 1; }
    .viewer-step:active span { color: var(--highlight); }
    .viewer-step:focus-visible { outline: none; }
    .viewer-step:focus-visible span { outline: 2px solid var(--highlight); outline-offset: 2px; }
    @media (prefers-reduced-motion: no-preference) {
        .viewer-step span { transition: opacity 120ms ease; }
    }
    :global(html[data-theme="light"]) .viewer-stage { background: rgb(var(--color-bg-primary)); }
    :global(html[data-theme="light"]) :is(.screenshot-fullscreen-exit, .screenshot-filmstrip) {
        color: rgb(var(--color-text-primary));
        background: rgba(var(--color-bg-secondary), .94);
        box-shadow: 0 4px 20px #10234426, 0 0 0 1px var(--color-border-primary);
    }
    :global(html[data-theme="light"]) .screenshot-fullscreen-exit:hover { background: var(--selection); color: var(--highlight); }
    :global(html[data-theme="light"]) .screenshot-filmstrip button { border-color: var(--color-border-primary); }
    :global(html[data-theme="light"]) .screenshot-filmstrip button[aria-current] { border-color: var(--highlight); box-shadow: 0 0 0 1px var(--highlight); }
    @media (max-width: 590px) {
        .gallery-toolbar { flex-wrap: wrap; padding-block: 12px; gap: 8px; }
        .gallery-filter { flex: 0 1 auto; max-width: 100%; }
        .gallery-actions { margin-left: auto; gap: 4px; }
        .gallery-actions > button { padding-inline: 8px; }
        .screenshot-viewer-footer { padding-inline: 10px; }
        .shot-metadata { gap: 8px; }
        .file-size { display: none; }
    }
    @media (max-width: 460px) {
        .gallery-filter, .gallery-actions { width: 100%; }
        .gallery-actions { justify-content: flex-end; }
        .gallery-modes { order: -1; margin-left: 0; margin-right: auto; }
        .shot-metadata { align-items: flex-start; flex-direction: column; gap: 0; font-size: 12px; }
        .shot-position { padding: 0; background: none; }
        .shot-date :global(svg) { display: none; }
    }
    @media (max-width: 380px) {
        .screenshot-game-name {
            position: absolute;
            width: 1px;
            max-width: none;
            height: 1px;
            overflow: hidden;
            clip-path: inset(50%);
        }
        .gallery-actions .delete-selection :global(svg) { display: none; }
    }
    .fullscreen-viewer-stage.fullscreen-cursor-hidden,
    .fullscreen-viewer-stage.fullscreen-cursor-hidden :global(*) {
        cursor: none !important;
    }
</style>
