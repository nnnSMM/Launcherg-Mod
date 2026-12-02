<script lang="ts">
  import type { ComponentType } from "svelte";
  import Router from "svelte-spa-router";
  import { routes } from "@/router/route";
  import { initialize, routeLoaded, syncSelectedToLocation } from "@/store/tabs";
  import { onMount, onDestroy } from "svelte";
  import { listenForTrackingState } from "@/store/startProcessMap";
  import { setupHistoryTracker } from "@/lib/historyTrack";
  import { backgroundState } from "@/store/background";
  import { location, replace } from "svelte-spa-router";
  import { fade } from "svelte/transition";
  import { isWorkDetailRoute } from "@/lib/routeHelper";
  import { reportError, setupGlobalErrorLogging } from "@/lib/errors";
  import { loadComponentWithDeadline } from "@/lib/componentLoader";
  import { isStandalonePwa } from "@/lib/pwa";
  import { shouldRunMainAppStartup } from "@/lib/appStartup";
  import { listen } from "@tauri-apps/api/event";
  import { commandGetLaunchRequest } from "@/lib/command";
  import { createLaunchModeRouting, type LaunchRequest } from "@/lib/launchModeRouting";

  $: isWorkDetail = isWorkDetailRoute($location);
  $: isBigPictureRoute = windowLabel === "main" && $location === "/big-picture";
  $: isMemoRoute = windowLabel === "main" && /^\/memos\/[^/]+$/.test($location);
  let previousRoute = $location;
  $: if (previousRoute !== $location) {
    const leavingEditor = previousRoute === "/settings/design";
    previousRoute = $location;
    if (leavingEditor && $extensionEditorRecovery) { extensionEditorRecovery.set(false); extensionNativeView.set(false); }
  }

  import { getCurrentWindow } from "@tauri-apps/api/window";

  import InitializationOverlay from "@/components/UI/InitializationOverlay.svelte";
  import LoadFailure from "@/components/UI/LoadFailure.svelte";
  import RouteLoading from "@/components/UI/RouteLoading.svelte";
  import { theme } from "@/store/theme";
  import { customDesign, customDesignState, effectiveCustomDesign, CUSTOM_DESIGN_KEY } from "@/store/customDesign";
  import { designPackVariables } from "@/lib/designPack";
  import { applyPulseShell } from "@/lib/pulseShell";
  import { isBuiltinPulse } from "@/lib/pulseDesign";
  import { applyShioriShell } from "@/lib/shioriShell";
  import { isBuiltinShiori } from "@/lib/shioriDesign";
  import { applyPortalStyles, applySurfaceStyles, applyTooltipStyles } from "@/lib/designSurfaceStyles";
  import type { DesignSurface } from "@/lib/designPack";
  import ExtensionWorkspace from "@/components/UI/ExtensionWorkspace.svelte";
  import DesignStudioFrame from "@/components/UI/DesignStudioFrame.svelte";
  import { extensionNativeView, extensionEditorRecovery } from "@/store/extensionView";
  import { isExtensionWorkspaceRoute, editExtension } from "@/lib/extensionNavigation";
  let activeExtension: import("@/lib/designPack").DesignExtension | undefined;
  $: {
    const enabled = shouldRunMainStartup && !isBigPictureRoute;
    customDesign.setRenderingEnabled(enabled);
    activeExtension = enabled ? $effectiveCustomDesign?.extension : undefined;
  }
  $: showExtension = !!activeExtension && !$extensionNativeView && !isBigPictureRoute && $location !== "/settings/design" && (activeExtension.view === "workspace" ? isExtensionWorkspaceRoute($location, activeExtension.nativeRoutes) : $location === "/extensions/current");
  $: builtinPulseActive = shouldRunMainStartup && !$extensionNativeView && $customDesignState.active && isBuiltinPulse($customDesignState.pack);
  $: builtinShioriActive = $customDesignState.active && isBuiltinShiori($customDesignState.pack) && (!shouldRunMainStartup || !$extensionNativeView);
  $: styledMemo = isMemoRoute && $effectiveCustomDesign?.surfaces?.memo !== undefined;
  $: shellDesign = (showExtension || shouldRunMainStartup && !isBigPictureRoute && !$extensionNativeView && ($location === "/settings/design" || styledMemo || builtinPulseActive || builtinShioriActive)) ? $effectiveCustomDesign : null;
  let editorStyleFailed = false;
  let previousEditorExtension: typeof activeExtension;
  $: if (previousEditorExtension !== activeExtension) { previousEditorExtension = activeExtension; editorStyleFailed = false; }
  let customVariableNames: string[] = [];
  onDestroy(() => {
    customDesign.setRenderingEnabled(false);
    for (const key of customVariableNames) document.documentElement.style.removeProperty(key);
    delete document.documentElement.dataset.aiDesign;
    applyPulseShell(false);
    applyShioriShell(false);
    applySurfaceStyles(null);
    applyTooltipStyles(null);
    applyPortalStyles(null);
  });
  $: {
    for (const key of customVariableNames) document.documentElement.style.removeProperty(key);
    const variables = shellDesign ? designPackVariables(shellDesign, $theme) : {};
    customVariableNames = Object.keys(variables);
    for (const [key, value] of Object.entries(variables)) document.documentElement.style.setProperty(key, value);
    if (shellDesign) document.documentElement.dataset.aiDesign = "true";
    else delete document.documentElement.dataset.aiDesign;
    applyPulseShell(builtinPulseActive);
    applyShioriShell(builtinShioriActive, windowLabel);
  }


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
  let screenshotWindowComponentPromise: Promise<ComponentModule> | null = null;
  let trayMenuComponentPromise: Promise<ComponentModule> | null = null;
  let landingComponentPromise: Promise<ComponentModule> | null = null;
  let companionComponentPromise: Promise<ComponentModule> | null = null;
  let titleBarComponentPromise: Promise<ComponentModule> | null = null;
  let layoutComponentPromise: Promise<ComponentModule> | null = null;
  let importDropFilesComponentPromise: Promise<ComponentModule> | null = null;
  let screenshotNotificationComponentPromise: Promise<ComponentModule> | null = null;
  let didStartDetailRegistration = false;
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
  $: surface = (isCompanionRoute ? "companion" : isBigPictureRoute ? "bigPicture" : windowLabel === "overlay" ? "overlay" : windowLabel === "screenshot_window" ? "screenshotWindow" : windowLabel.startsWith("screenshot_notification_") ? "screenshotNotification" : windowLabel === "tray_menu" ? "trayMenu" : isMemoRoute && !$extensionNativeView ? "memo" : null) as DesignSurface | null;
  $: auxiliaryStyles = !isCompanionRoute && !isLandingRoute && $customDesignState.active && (windowLabel !== "main" || !$extensionNativeView) ? $customDesignState.pack?.surfaces : undefined;
  $: tooltipCss = auxiliaryStyles?.tooltip;
  $: portalsCss = auxiliaryStyles?.portals;
  $: applyTooltipStyles(tooltipCss);
  $: applyPortalStyles(portalsCss);
  $: if (!isCompanionRoute) applySurfaceStyles(surface, surface && $customDesignState.active ? $customDesignState.pack?.surfaces?.[surface] : null, () => { applyTooltipStyles(null); applyPortalStyles(null); }, surface === "overlay" && !!(tooltipCss || portalsCss));
  else if (document.documentElement.dataset.aiSurface !== "companion") applySurfaceStyles(null);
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
  $: if (shouldRunMainStartup && !didStartDetailRegistration) {
    didStartDetailRegistration = true;
    void loadComponentWithDeadline(async () => {
      const { registerCollectionElementDetailsForStartup } = await import(
        "@/lib/registerCollectionElementDetails"
      );
      await registerCollectionElementDetailsForStartup();
      const { sidebarCollectionElements } = await import("@/store/sidebarCollectionElements");
      await sidebarCollectionElements.refetch();
    }, "startup.collectionElementDetails").catch((error) => {
      reportError("startup.collectionElementDetails", error);
    });
  }
  $: if ($location === "/settings/display") {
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
    void import("@/lib/scrapeAllGame")
      .then(({ initializeAllGameCache }) => initializeAllGameCache())
      .catch((error) => reportError("startup.allGameCache", error));
    void import("@/store/works")
      .then(({ works }) => works.ensureRegisteredStories())
      .catch((error) => reportError("startup.works", error));
  };

  let didInitializeAppUpdate = false;
  const initializeAppUpdate = () => {
    if (didInitializeAppUpdate) {
      return;
    }
    didInitializeAppUpdate = true;
    void import("@/store/update")
      .then(({ appUpdate }) => appUpdate.initialize())
      .catch((error) => reportError("startup.update", error));
  };

  onMount(() => {
    const syncDesign = (event: StorageEvent) => {
      if (event.key === CUSTOM_DESIGN_KEY || event.key === null) customDesign.syncFromStorage();
    };
    window.addEventListener("storage", syncDesign);
    const openEditor = (event: KeyboardEvent) => {
      if (shouldRunMainStartup && event.ctrlKey && event.shiftKey && event.code === "KeyD") {
        event.preventDefault(); void editExtension(true);
      }
    };
    window.addEventListener("keydown", openEditor);
    if (!isCompanionRoute) {
      void theme.initialize().catch((error) => {
        reportError("startup.theme", error);
      });
    }
    isMounted = true;
    const cleanupGlobalErrorLogging = setupGlobalErrorLogging();
    // Remove stale demo memo samples generated by older demo builds.
    const demoIds = [39837, 27059, 38696, 38631, 26245, 28941, 30122, 25861, 20988, 31106, 31597, 38794];
    demoIds.forEach((id) => {
      const key = `smde_memo-${id}`;
      const val = localStorage.getItem(key);
      if (val && (val.includes("自動生成サンプルメモ") || val.includes("攻略進捗とメモ"))) {
        localStorage.removeItem(key);
      }
    });

    const stopTrackingSync = shouldRunMainStartup ? listenForTrackingState() : undefined;
    if (shouldRunMainStartup) {
      initializeMainApp();
      initializeAppUpdate();
    }

    let cleanupTooltips = () => {};
    let didUnmount = false;
    void import("@/lib/tooltip").then(({ setupGlobalTooltips }) => {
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
      window.removeEventListener("storage", syncDesign);
      window.removeEventListener("keydown", handleKeydown);
      window.removeEventListener("keydown", openEditor);
      if (!isCompanionRoute) {
        document.removeEventListener("focusin", handleFocusIn);
        window.removeEventListener("scroll", preventScroll);
      }
      stopTrackingSync?.();
      cleanupGlobalErrorLogging();
      cleanupLaunchModeRouting();
      cleanupTooltips();
      cleanupHistory();
    };
  });

  $: if (isMounted && shouldRunMainStartup) {
    initializeMainApp();
    initializeAppUpdate();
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
    class="relative h-full w-full font-sans overflow-hidden flex flex-col transition-colors duration-300"
    class:bg-bg-primary={!isWorkDetail}
    class:bg-transparent={isWorkDetail}
    class:big-picture-shell={isBigPictureRoute}
    on:scroll={handleMainScroll}
  >
    {#if isLaunchModeReady && titleBarComponentPromise && !isBigPictureRoute}
      {#await titleBarComponentPromise then module}
        <svelte:component this={module.default} heightClass="h-10" design={shellDesign} />
      {:catch error}
        <LoadFailure {error} scope="component.titleBar" />
      {/await}
    {/if}
    {#if $backgroundState.imageUrl}
      {#key $backgroundState.imageUrl}
        <div
          transition:fade={{ duration: 300 }}
          class="absolute inset-0 bg-cover bg-center z-0 transition-all duration-500 ease-out transform"
          class:opacity-85={isWorkDetail}
          class:scale-100={isWorkDetail}
          class:blur-2xl={!isWorkDetail}
          class:opacity-50={!isWorkDetail}
          class:hidden={isBigPictureRoute}
          style="background-image: url('{$backgroundState.imageUrl}'); {isWorkDetail ? 'filter: blur(64px) brightness(1.0);' : ''}"
        />
      {/key}
    {/if}
    <div class="relative flex-1 w-full z-10 min-h-0">
        {#if !isLaunchModeReady}
          <RouteLoading />
        {:else if showExtension && activeExtension}
          {#key activeExtension}<ExtensionWorkspace extension={activeExtension} />{/key}
        {:else if shellDesign && $location === "/settings/design" && !editorStyleFailed}
          {#key shellDesign.extension}<DesignStudioFrame extension={shellDesign.extension} on:failure={() => editorStyleFailed = true} />{/key}
        {:else if layoutComponentPromise}
          {#await layoutComponentPromise then module}
            <svelte:component this={module.default} hideChrome={isBigPictureRoute}>
              <div class="route-viewport absolute inset-0">
                <Router {routes} on:routeLoaded={(event) => { if (event.detail.location !== "/big-picture") routeLoaded(event); }} />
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
    </div>
  </main>
{/if}
