<script lang="ts">
  import type { ComponentType } from "svelte";
  import Router, { type RouteLoadedEvent, type RouteLoadingEvent } from "svelte-spa-router";
  import { routes, type RouteLoadingData } from "@/router/route";
  import { initialize, routeLoaded, syncSelectedToLocation } from "@/store/tabs";
  import { onMount } from "svelte";
  import { dmmShortcutGuideId, listenForTrackingState } from "@/store/startProcessMap";
  import DmmShortcutGuide from "@/components/Work/DmmShortcutGuide.svelte";
  import DmmLaunchWait from "@/components/Work/DmmLaunchWait.svelte";
  import { setupHistoryTracker } from "@/lib/historyTrack";
  import { backgroundState } from "@/store/background";
  import { location, replace } from "svelte-spa-router";
  import { fade } from "svelte/transition";
  import { isWorkDetailRoute } from "@/lib/routeHelper";
  import { reportError, setupGlobalErrorLogging } from "@/lib/errors";
  import { loadComponentWithDeadline } from "@/lib/componentLoader";
  import { isStandalonePwa } from "@/lib/pwa";
  import { get } from "svelte/store";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { afterStartupFrame, shouldRunMainAppStartup } from "@/lib/appStartup";
  import { listen } from "@tauri-apps/api/event";
  import { commandGetLaunchRequest } from "@/lib/command";
  import { createLaunchModeRouting, type LaunchRequest } from "@/lib/launchModeRouting";

  $: isWorkDetail = isWorkDetailRoute($location);
  $: isBigPictureRoute = windowLabel === "main" && $location === "/big-picture";
  import { getCurrentWindow } from "@tauri-apps/api/window";

  import InitializationOverlay from "@/components/UI/InitializationOverlay.svelte";
  import LoadFailure from "@/components/UI/LoadFailure.svelte";
  import RouteLoading from "@/components/UI/RouteLoading.svelte";
  import { receiveMemoStorage } from "@/store/memoState";
  import { theme } from "@/store/theme";
  const isPublicDemoBuild = __PUBLIC_DEMO_BUILD__;
  const isStandalonePublicPwa = isPublicDemoBuild && isStandalonePwa();
  const isTauriRuntime =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const windowLabel = isTauriRuntime ? getCurrentWindow().label : "main";
  type ComponentModule = { default: ComponentType };
  let didInitializeMainApp = false;
  let cleanupLaunchModeRouting = () => {};
  let isMounted = false;
  let isLaunchModeReady = !isTauriRuntime;
  let overlayComponentPromise: Promise<ComponentModule> | null = null;
  const memoGame = /^play_memo_(?:scaled_)?(-?\d+)$/.exec(windowLabel);
  const playMemo = memoGame
    ? loadComponentWithDeadline(() => import("@/views/PlayMemo.svelte"), "component.playMemo")
    : null;
  let screenshotWindowComponentPromise: Promise<ComponentModule> | null = null;
  let trayMenuComponentPromise: Promise<ComponentModule> | null = null;
  let landingComponentPromise: Promise<ComponentModule> | null = null;
  let companionComponentPromise: Promise<ComponentModule> | null = null;
  let titleBarComponentPromise: Promise<ComponentModule> | null = null;
  let layoutComponentPromise: Promise<ComponentModule> | null = null;
  let importDropFilesComponentPromise: Promise<ComponentModule> | null = null;
  let screenshotNotificationComponentPromise: Promise<ComponentModule> | null = null;
  let startup: ReturnType<typeof afterStartupFrame> | undefined;
  let releaseLibrary = () => {};
  const isCompanionDocument =
    typeof window !== "undefined" &&
    window.location.pathname.endsWith("/companion.html");

  $: shouldOpenCompanionFromStandaloneStart =
    isStandalonePublicPwa &&
    !isCompanionDocument &&
    ($location === "/" || $location === "/landing");
  $: isCompanionRoute =
    isCompanionDocument ||
    $location === "/companion" ||
    shouldOpenCompanionFromStandaloneStart;
  $: isLandingRoute =
    isPublicDemoBuild &&
    !isCompanionRoute &&
    ($location === "/" || $location === "/landing");
  $: shouldRunMainStartup = shouldRunMainAppStartup({
    windowLabel,
    isLandingRoute,
    isCompanionRoute,
    isScreenshotNotification,
  });
  $: if (windowLabel === "overlay" && !overlayComponentPromise) {
    overlayComponentPromise = loadComponentWithDeadline(
      () => import("@/views/Overlay.svelte"),
      "component.overlay",
    );
  }
  $: if (
    windowLabel === "screenshot_window" &&
    !screenshotWindowComponentPromise
  ) {
    screenshotWindowComponentPromise = loadComponentWithDeadline(
      () => import("@/views/ScreenshotWindow.svelte"),
      "component.screenshotWindow",
    );
  }
  $: isScreenshotNotification = windowLabel.startsWith("screenshot_notification");
  $: if (
    isScreenshotNotification &&
    !screenshotNotificationComponentPromise
  ) {
    screenshotNotificationComponentPromise = loadComponentWithDeadline(
      () => import("@/views/ScreenshotNotification.svelte"),
      "component.screenshotNotification",
    );
  }
  $: if (windowLabel === "tray_menu" && !trayMenuComponentPromise) {
    trayMenuComponentPromise = loadComponentWithDeadline(
      () => import("@/views/TrayMenu.svelte"),
      "component.trayMenu",
    );
  }
  $: if (isLandingRoute && !landingComponentPromise) {
    landingComponentPromise = loadComponentWithDeadline(
      () => import("@/views/Landing.svelte"),
      "component.landing",
    );
  }
  $: if (isCompanionRoute && !companionComponentPromise) {
    companionComponentPromise = loadComponentWithDeadline(
      () => import("@/views/MobileCompanion.svelte"),
      "component.companion",
    );
  }
  $: if (
    windowLabel === "main" &&
    !isLandingRoute &&
    !isCompanionRoute &&
    !titleBarComponentPromise
  ) {
    titleBarComponentPromise = loadComponentWithDeadline(
      () => import("@/components/TitleBar.svelte"),
      "component.titleBar",
    );
  }
  $: if (
    windowLabel === "main" &&
    !isLandingRoute &&
    !isCompanionRoute &&
    !layoutComponentPromise
  ) {
    layoutComponentPromise = loadComponentWithDeadline(
      () => import("@/layouts/Layout.svelte"),
      "component.layout",
    );
  }
  $: if (
    windowLabel === "main" &&
    !isLandingRoute &&
    !isCompanionRoute &&
    !importDropFilesComponentPromise
  ) {
    importDropFilesComponentPromise = loadComponentWithDeadline(
      () => import("@/components/Home/ImportDropFiles.svelte"),
      "component.importDropFiles",
    );
  }
  $: if ($location === "/settings/design" || $location === "/extensions/current") {
    replace(isPublicDemoBuild ? "/demo" : "/");
  } else if ($location === "/settings/display") {
    replace("/settings/shortcut");
  }
  $: if (shouldRunMainStartup) {
    syncSelectedToLocation($location);
  }

  const handleMainScroll = (e: Event) => {
    const target = e.currentTarget as HTMLElement;
    if (target.scrollTop !== 0) {
      target.scrollTop = 0;
    }
  };

  const initializeMainApp = () => {
    if (didInitializeMainApp) {
      return;
    }
    didInitializeMainApp = true;
    if (isTauriRuntime) {
      releaseLibrary = sidebarCollectionElements.preload();
      const routing = createLaunchModeRouting({
        subscribe: (receive) => listen<LaunchRequest>("launch-request", (event) => receive(event.payload)),
        read: commandGetLaunchRequest,
        initialize: (mode) => initialize(mode === "big-picture"),
        navigate: replace,
        currentPath: () => window.location.hash.replace(/^#/, ""),
        onError: (error) => reportError("startup.launchMode", error),
      });
      cleanupLaunchModeRouting = routing.dispose;
      void routing.ready.then(() => {
        if (isMounted) isLaunchModeReady = true;
      });
    } else {
      void initialize();
    }
    startup = afterStartupFrame(() => {
      releaseLibrary();
      startMaintenance();
    });
  };

  let pendingRoute: RouteLoadingData | undefined;
  const handleRouteLoading = (event: RouteLoadingEvent) => {
    pendingRoute = event.detail.userData as RouteLoadingData | undefined;
  };

  const handleRouteLoaded = (event: RouteLoadedEvent) => {
    pendingRoute = undefined;
    startup?.ready();
    if (event.detail.location !== "/big-picture") routeLoaded(event);
  };

  const startMaintenance = () => {
    if (isTauriRuntime && !isPublicDemoBuild) {
      void import("@/lib/repairGameImages")
        .then(({ repairGameImagesForStartup }) => repairGameImagesForStartup())
        .catch((error) => reportError("startup.gameImages", error));
    }
    void loadComponentWithDeadline(async () => {
      const { registerCollectionElementDetailsForStartup } = await import(
        "@/lib/registerCollectionElementDetails"
      );
      const changed = await registerCollectionElementDetailsForStartup();
      if (changed !== false || get(sidebarCollectionElements.error)) {
        await sidebarCollectionElements.refetch();
      }
    }, "startup.collectionElementDetails").catch((error) => {
      reportError("startup.collectionElementDetails", error);
    });
    void import("@/lib/scrapeAllGame")
      .then(({ initializeAllGameCache }) => initializeAllGameCache())
      .catch((error) => reportError("startup.allGameCache", error));
    void import("@/store/works")
      .then(({ works }) => works.ensureRegisteredStories())
      .catch((error) => reportError("startup.works", error));
    void import("@/store/update")
      .then(({ appUpdate }) => appUpdate.initialize())
      .catch((error) => reportError("startup.update", error));
  };

  onMount(() => {
    const syncStorage = (event: StorageEvent) => {
      theme.onStorage(event);
      if (windowLabel === "main") receiveMemoStorage(event);
    };
    if (!isCompanionRoute) {
      window.addEventListener("storage", syncStorage);
      void theme.initialize().catch((error) => {
        reportError("startup.theme", error);
      });
    }
    isMounted = true;
    const cleanupGlobalErrorLogging = setupGlobalErrorLogging();
    // Only the public demo used sample memos. Auxiliary WebViews share storage.
    if (isPublicDemoBuild && windowLabel === "main" && !isCompanionRoute) {
      const demoIds = [39837, 27059, 38696, 38631, 26245, 28941, 30122, 25861, 20988, 31106, 31597, 38794];
      demoIds.forEach((id) => {
        const key = `smde_memo-${id}`;
        const val = localStorage.getItem(key);
        if (val && (val.includes("自動生成サンプルメモ") || val.includes("攻略進捗とメモ"))) {
          localStorage.removeItem(key);
        }
      });
    }

    const stopTrackingSync = shouldRunMainStartup ? listenForTrackingState() : undefined;
    if (shouldRunMainStartup) {
      initializeMainApp();
    }

    let cleanupTooltips = () => {};
    let didUnmount = false;
    if (windowLabel !== "overlay" && !isScreenshotNotification) void import("@/lib/tooltip").then(({ setupGlobalTooltips }) => {
      if (didUnmount) {
        return;
      }
      cleanupTooltips = setupGlobalTooltips();
    }).catch((error) => reportError("startup.tooltips", error));
    const cleanupHistory = setupHistoryTracker();

    // Prevent the WebView from scrolling after focus moves.
    const handleFocusIn = () => {
      setTimeout(() => {
        if (window.scrollY !== 0) {
          window.scrollTo(0, 0);
        }
        const mainElement = document.querySelector("main");
        if (mainElement && mainElement.scrollTop !== 0) {
          mainElement.scrollTop = 0;
        }
      }, 0);
    };
    if (!isCompanionRoute) {
      document.addEventListener("focusin", handleFocusIn);
    }

    const preventScroll = () => {
      if (window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    };
    if (!isCompanionRoute) {
      window.addEventListener("scroll", preventScroll, { passive: true });
    }

    // Disable reload shortcuts inside the app shell.
    const handleKeydown = (e: KeyboardEvent) => {
      if (
        e.key === "F5" ||
        (e.ctrlKey && e.key === "r") ||
        (e.metaKey && e.key === "r")
      ) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", handleKeydown);

    return () => {
      didUnmount = true;
      isMounted = false;
      window.removeEventListener("keydown", handleKeydown);
      if (!isCompanionRoute) {
        window.removeEventListener("storage", syncStorage);
        document.removeEventListener("focusin", handleFocusIn);
        window.removeEventListener("scroll", preventScroll);
      }
      stopTrackingSync?.();
      cleanupGlobalErrorLogging();
      startup?.cancel();
      releaseLibrary();
      cleanupLaunchModeRouting();
      cleanupTooltips();
      cleanupHistory();
    };
  });

  $: if (isMounted && shouldRunMainStartup) {
    initializeMainApp();
  }
  $: if (isMounted && shouldOpenCompanionFromStandaloneStart) {
    replace("/companion");
  }
</script>

{#if windowLabel === "overlay" && overlayComponentPromise}
  {#await overlayComponentPromise then module}
    <svelte:component this={module.default} />
  {:catch error}
    <LoadFailure {error} scope="component.overlay" />
  {/await}
{:else if memoGame && playMemo}
  {#await playMemo then module}
    <svelte:component this={module.default} gameId={Number(memoGame[1])} />
  {:catch error}
    <LoadFailure {error} scope="component.playMemo" />
  {/await}
{:else if windowLabel === "screenshot_window" && screenshotWindowComponentPromise}
  {#await screenshotWindowComponentPromise then module}
    <svelte:component this={module.default} />
  {:catch error}
    <LoadFailure {error} scope="component.screenshotWindow" />
  {/await}
{:else if isScreenshotNotification && screenshotNotificationComponentPromise}
  {#await screenshotNotificationComponentPromise then module}
    <svelte:component this={module.default} />
  {:catch error}
    <LoadFailure {error} scope="component.screenshotNotification" />
  {/await}
{:else if windowLabel === "tray_menu" && trayMenuComponentPromise}
  {#await trayMenuComponentPromise then module}
    <svelte:component this={module.default} />
  {:catch error}
    <LoadFailure {error} scope="component.trayMenu" />
  {/await}
{:else if isLandingRoute && landingComponentPromise}
  {#await landingComponentPromise then module}
    <svelte:component this={module.default} />
  {:catch error}
    <LoadFailure {error} scope="component.landing" />
  {/await}
{:else if isCompanionRoute && companionComponentPromise}
  {#await companionComponentPromise then module}
    <svelte:component this={module.default} />
  {:catch error}
    <LoadFailure {error} scope="component.companion" />
  {/await}
{:else}
  <main
    class="relative h-full w-full font-sans overflow-hidden flex flex-col bg-bg-primary"
    class:desktop-shell={!isBigPictureRoute}
    class:big-picture-shell={isBigPictureRoute}
    on:scroll={handleMainScroll}
  >
    {#if isLaunchModeReady && titleBarComponentPromise && !isBigPictureRoute}
      {#await titleBarComponentPromise then module}
        <svelte:component this={module.default} heightClass="h-10" />
      {:catch error}
        <LoadFailure {error} scope="component.titleBar" />
      {/await}
    {/if}
    {#if $backgroundState.imageUrl && !isWorkDetail && !isBigPictureRoute}
      {#key $backgroundState.imageUrl}
        <div
          transition:fade={{ duration: 300 }}
          class="absolute inset-0 bg-cover bg-center z-0 blur-2xl opacity-50"
          style="background-image: url('{$backgroundState.imageUrl}')"
        />
      {/key}
    {/if}
    <div class="relative flex-1 w-full z-10 min-h-0">
        {#if !isLaunchModeReady}
          <RouteLoading />
        {:else if layoutComponentPromise}
          {#await layoutComponentPromise then module}
            <svelte:component this={module.default} hideChrome={isBigPictureRoute}>
              <div class="route-viewport absolute inset-0">
                <Router {routes} on:routeLoading={handleRouteLoading} on:routeLoaded={handleRouteLoaded} />
                <svelte:component this={pendingRoute?.loadingComponent} />
              </div>
            </svelte:component>
          {:catch error}
            <LoadFailure {error} scope="component.layout" />
          {/await}
        {/if}
      {#if importDropFilesComponentPromise}
        {#await importDropFilesComponentPromise then module}
          <svelte:component this={module.default} />
        {:catch error}
          <LoadFailure {error} scope="component.importDropFiles" />
        {/await}
      {/if}
      <InitializationOverlay />
      <DmmLaunchWait />
      {#if $dmmShortcutGuideId !== null}
        {#key $dmmShortcutGuideId}
          <DmmShortcutGuide
            gameId={$dmmShortcutGuideId}
            gameName={$sidebarCollectionElements.find(game => game.id === $dmmShortcutGuideId)?.gamename}
            on:close={() => dmmShortcutGuideId.set(null)}
          />
        {/key}
      {/if}
    </div>
  </main>
{/if}
