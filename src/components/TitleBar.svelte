<script lang="ts">
  import { onMount, tick, setContext } from "svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import Icon from "/icon.png";
  import tippy, { type Props as TippyOption } from "tippy.js";
  import { link, push, location } from "svelte-spa-router";
  import { isWorkDetailRoute } from "@/lib/routeHelper";
  import { BIG_PICTURE_PATH } from "@/lib/bigPicture";
  import {
    openSettingsTab,
    openShortcutSettingsTab,
    openStatsTab,
  } from "@/store/tabs";

  $: isWorkDetail = isWorkDetailRoute($location);
  import APopover from "@/components/UI/APopover.svelte";
  import ImportPopover from "@/components/Sidebar/ImportPopover.svelte";
  import ImportAutomatically from "@/components/Sidebar/ImportAutomatically.svelte";
  import ImportManually from "@/components/Sidebar/ImportManually.svelte";
  import {
    commandSaveMainWindowState,
    commandUpsertCollectionElement,
  } from "@/lib/command";
  import { registerCollectionElementDetails } from "@/lib/registerCollectionElementDetails";
  import { showErrorToast, showInfoToast } from "@/lib/toast";
  import { showGameRegistrationToast } from "@/lib/gameRegistrationToast";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import type { AllGameCacheOne } from "@/lib/types";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { autoImportProgress } from "@/store/autoImportProgress";
  import { showSidebar } from "@/store/showSidebar";
  import { canGoBack, canGoForward } from "@/lib/historyTrack";
  import { theme, type AppTheme } from "@/store/theme";
  import UpdateBadge from "@/components/Update/UpdateBadge.svelte";
  import UpdateDialog from "@/components/Update/UpdateDialog.svelte";
  import { appUpdate } from "@/store/update";
  import QrCode from "@/components/Work/QRCode.svelte";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import ExtensionAccess from "@/components/UI/ExtensionAccess.svelte";
  import { titlebarActions, titlebarToolOrder, type TitlebarAction } from "@/lib/designTitlebar";
  import { editExtension, showStandardWorkspace } from "@/lib/extensionNavigation";
  import GeneratedTitlebar from "@/components/UI/GeneratedTitlebar.svelte";
  import type { DesignPack } from "@/lib/designPack";
  import { dismissTitlebarImport } from "@/lib/titlebarImportDismiss";
  import { shouldStartTitlebarDrag } from "@/lib/titlebarDrag";
  import { handleExternalLink, handleMarkdownClick } from "@/lib/utils";
  import { nativePresentation, NATIVE_PRESENTATION_CONTEXT } from "@/lib/nativePresentation";

  export let variant: "main" | "screenshot" = "main";
  export let heightClass: string = "h-8";
  export let design: DesignPack | null = null;
  const sides = ["left", "right"] as const;
  let titlebarFailed = false;
  let previousTitlebar: DesignPack["titlebar"];
  let isOpenGeneratedImport = false;
  let titlebarElement: HTMLElement;
  let importTop = 48;
  let importLeft = 16;
  let importPanel: HTMLElement | null = null;
  let importPositioned = false;
  const titlebarPresentationSource = () => titlebarElement?.querySelector(".generated-titlebar")?.shadowRoot?.querySelector<HTMLElement>("button");
  setContext(NATIVE_PRESENTATION_CONTEXT, titlebarPresentationSource);
  const titlebarPresentation = nativePresentation(titlebarPresentationSource);
  $: if (previousTitlebar !== design?.titlebar) { previousTitlebar = design?.titlebar; titlebarFailed = false; isOpenGeneratedImport = false; }
  $: generated = variant === "main" && !!design?.titlebar && !titlebarFailed;
  $: if (!generated) isOpenGeneratedImport = false;
  $: { $location; isOpenGeneratedImport = false; }
  $: regions = design?.extension.view === "workspace" ? { left: ["back", "forward", "add"] as (keyof typeof titlebarActions)[], right: titlebarToolOrder.filter(action => ["design", "theme", "companion", "big-picture"].includes(action)) } : { left: ["sidebar", "back", "forward", "home", "add"] as (keyof typeof titlebarActions)[], right: titlebarToolOrder };

  const appWindow = getCurrentWindow();
  const isDemoBuild = __PUBLIC_DEMO_BUILD__;
  const navLabels = {
    back: "\u623b\u308b",
    forward: "\u9032\u3080",
    home: "\u30db\u30fc\u30e0",
    gameAdd: "\u30b2\u30fc\u30e0\u8ffd\u52a0",
    addShort: "\u8ffd\u52a0",
    shortcut: "\u30b7\u30e7\u30fc\u30c8\u30ab\u30c3\u30c8",
    mobileCompanion: "\u30b3\u30f3\u30c8\u30ed\u30fc\u30e9\u30fc",
    bigPicture: "ビッグピクチャーモード",
    dark: "\u30c0\u30fc\u30af\u30e2\u30fc\u30c9",
    light: "\u30e9\u30a4\u30c8\u30e2\u30fc\u30c9",
    stats: "\u7d71\u8a08",
    bulkEdit: "\u30d7\u30ec\u30a4\u72b6\u614b\u4e00\u62ec\u7de8\u96c6",
    help: "\u30d8\u30eb\u30d7",
    toggleSidebar: "\u30b5\u30a4\u30c9\u30d0\u30fc\u306e\u5207\u308a\u66ff\u3048",
  };
  const demoRegistrationDisabledMessage =
    "demo \u3067\u306f\u30b2\u30fc\u30e0\u767b\u9332\u306f\u3067\u304d\u307e\u305b\u3093\u3002\u30db\u30fc\u30e0\u306e\u300c\u30d5\u30a9\u30eb\u30c0\u7d10\u3065\u3051\u3092\u8a66\u3059\u300d\u3067\u5224\u5b9a\u3060\u3051\u78ba\u8a8d\u3067\u304d\u307e\u3059\u3002";

  let isMaximized = false;
  let isOpenImportAutomatically = false;
  let isOpenImportManually = false;
  let isOpenMobileCompanion = false;
  let closeButton: HTMLButtonElement;
  let closeHover: "normal" | "closing" | "suppressed" = "normal";
  $: closeHoverClass = closeHover === "normal"
    ? ($theme === "light" ? "hover:bg-black/10" : "hover:bg-bg-tertiary/40") + " hover:text-accent-error"
    : "";

  $: themeButtonLabel = $theme === "dark" ? navLabels.dark : navLabels.light;

  $: titlebarIconButtonClass =
    `h-8 w-8 flex items-center justify-center rounded-md cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-accent bg-transparent border border-transparent text-text-secondary ${
      $theme === "light" ? "hover:bg-black/10" : "hover:bg-bg-tertiary/40"
    } hover:text-text-primary`;
  const titlebarTooltipAction = (node: HTMLElement, label: string) => {
    const tp = tippy(node, {
      content: label,
      placement: "bottom",
      theme: "titlebar",
      arrow: false,
      delay: [0, 0],
      offset: [0, 6],
    } satisfies Partial<TippyOption>);

    return {
      update(nextLabel: string) {
        tp.setProps({ content: nextLabel });
      },
      destroy() {
        tp.destroy();
      },
    };
  };

  const importManually = async (arg: {
    exePath: string | null;
    lnkPath: string | null;
    gameCache: AllGameCacheOne;
  }) => {
    if (isDemoBuild) {
      showInfoToast(demoRegistrationDisabledMessage);
      isOpenImportManually = false;
      return;
    }
    try {
      await commandUpsertCollectionElement(arg);
      try {
        await registerCollectionElementDetails();
      } catch (e) {
        reportError("import.manual.details", e);
      }
      showGameRegistrationToast(arg.gameCache);
    } catch (e) {
      reportError("import.manual.upsert", e);
      showErrorToast(getFriendlyErrorMessage(e, `${arg.gameCache.gamename}\u306e\u767b\u9332\u306b\u5931\u6557\u3057\u307e\u3057\u305f`));
    } finally {
      try {
        await sidebarCollectionElements.refetch();
      } catch (error) {
        reportError("import.manual.refetch", error);
      }
      isOpenImportManually = false;
    }
  };

  onMount(() => {
    const openImport = () => { if (variant === "main") runAction("add"); };
    window.addEventListener("launcherg-open-import", openImport);
    window.addEventListener("resize", positionGeneratedImport);
    window.addEventListener("scroll", positionGeneratedImport, true);
    const setup = async () => {
      isMaximized = await appWindow.isMaximized();
      return appWindow.onResized(() => {
        void appWindow
          .isMaximized()
          .then((nextIsMaximized) => {
            isMaximized = nextIsMaximized;
          })
          .catch((error) => reportError("window.resize", error));
      });
    };

    const cleanup = manageAsyncCleanup(
      setup(),
      (error) => reportError("window.resize.listen", error),
    );
    return () => { cleanup(); window.removeEventListener("launcherg-open-import", openImport); window.removeEventListener("resize", positionGeneratedImport); window.removeEventListener("scroll", positionGeneratedImport, true); };
  });

  async function saveMainWindowStateIfNeeded() {
    if (variant !== "main") return;
    try {
      await commandSaveMainWindowState();
    } catch (e) {
      reportError("window.saveState", e);
    }
  }

  async function minimize() {
    console.log("minimize clicked");
    await saveMainWindowStateIfNeeded();
    appWindow.minimize().catch(console.error);
  }

  function toggleMaximize() {
    console.log("toggleMaximize clicked");
    appWindow.toggleMaximize().catch(console.error);
  }

  async function closeWindow() {
    if (isDemoBuild && variant === "main") {
      push("/landing");
      return;
    }
    if (closeHover === "closing") return;
    // A hidden WebView can keep :hover without receiving a pointerleave.
    closeHover = "closing";
    closeButton?.blur();
    try {
      await saveMainWindowStateIfNeeded();
      await appWindow.close();
      closeHover = "suppressed";
    } catch (error) {
      closeHover = "normal";
      reportError("window.close", error);
    }
  }

  function resumeCloseHover(event: PointerEvent) {
    if (closeHover === "suppressed" && event.isTrusted) closeHover = "normal";
  }

  function startDragging(e: MouseEvent) {
    if (!generated && shouldStartTitlebarDrag(e, titlebarElement)) {
      appWindow.startDragging().catch(console.error);
    }
  }

  function goBack() {
    window.history.back();
  }

  function goForward() {
    window.history.forward();
  }

  async function toggleTheme() {
    const targetTheme: AppTheme = $theme === "dark" ? "light" : "dark";
    try {
      await theme.set(targetTheme);
    } catch (error) {
      reportError("theme.toggle", error);
      showErrorToast(getFriendlyErrorMessage(error, "テーマの切り替えに失敗しました"));
    }
  }
  function openMobileCompanion() {
    isOpenMobileCompanion = true;
  }
  function updateAnchor() {
    return generated
      ? titlebarElement?.querySelector(".generated-titlebar")?.shadowRoot?.querySelector<HTMLElement>('[data-titlebar-action="update"]')
      : titlebarElement?.querySelector<HTMLElement>('[data-update-badge]');
  }
  function importAnchor() {
    return titlebarElement?.querySelector(".generated-titlebar")?.shadowRoot?.querySelector<HTMLElement>('[data-titlebar-action="add"]')
      ?? titlebarElement?.querySelector<HTMLElement>('[data-standard-add]');
  }
  async function positionGeneratedImport() {
    await tick();
    const anchor = importAnchor();
    if (!isOpenGeneratedImport || !importPanel || !anchor || anchor.hidden || !anchor.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    importLeft = Math.max(8, Math.min(rect.left, window.innerWidth - importPanel.offsetWidth - 8));
    importTop = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - importPanel.offsetHeight - 8));
    importPositioned = true;
  }
  $: if (isOpenGeneratedImport && importPanel) void positionGeneratedImport();
  $: if (!isOpenGeneratedImport) importPositioned = false;
  const importPresentation = (node: HTMLElement) => nativePresentation(importAnchor() ?? undefined)(node);
  function actionLabel(action: keyof typeof titlebarActions) {
    return ({ sidebar: navLabels.toggleSidebar, back: navLabels.back, forward: navLabels.forward, home: navLabels.home, add: navLabels.gameAdd, shortcuts: navLabels.shortcut, companion: navLabels.mobileCompanion, "big-picture": navLabels.bigPicture, theme: themeButtonLabel, stats: navLabels.stats, "play-status": navLabels.bulkEdit, help: navLabels.help })[action];
  }
  function actionIcon(action: keyof typeof titlebarActions) {
    return ({ sidebar: $showSidebar ? "i-material-symbols:left-panel-close-outline" : "i-material-symbols:left-panel-open-outline", back: "i-material-symbols:arrow-back-rounded", forward: "i-material-symbols:arrow-forward-rounded", home: "i-material-symbols:home-outline-rounded", add: "i-material-symbols:library-add-outline-rounded", shortcuts: "i-material-symbols:keyboard-outline-rounded", companion: "i-material-symbols:sports-esports-outline-rounded", "big-picture": "i-material-symbols:fullscreen-rounded", theme: $theme === "dark" ? "i-material-symbols:dark-mode-outline-rounded" : "i-material-symbols:light-mode-outline-rounded", stats: "i-material-symbols-bar-chart-rounded", "play-status": "i-material-symbols:fact-check-outline-rounded", help: "i-material-symbols:help-outline-rounded" })[action];
  }
  function runAction(action: TitlebarAction) {
    if (action === "update") appUpdate.toggleDialog();
    else if (action === "design") void editExtension();
    else if (action === "standard") void showStandardWorkspace();
    else if (action === "minimize") void minimize();
    else if (action === "maximize") void toggleMaximize();
    else if (action === "close") void closeWindow();
    else if (action === "add") {
      isOpenGeneratedImport = !isOpenGeneratedImport;
    }
    else if (action === "home") void push(isDemoBuild ? "/demo" : "/");
    else if (action === "help") void handleExternalLink("https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md");
    else if (action === "sidebar") showSidebar.update(v => !v);
    else if (action === "back") goBack();
    else if (action === "forward") goForward();
    else if (action === "shortcuts") openShortcutSettingsTab();
    else if (action === "companion") openMobileCompanion();
    else if (action === "big-picture") void push(BIG_PICTURE_PATH);
    else if (action === "theme") void toggleTheme();
    else if (action === "stats") openStatsTab();
    else if (action === "play-status") openSettingsTab();
  }
</script>

<svelte:window on:pointermove={resumeCloseHover} />

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div on:mousedown={startDragging} class="titlebar {heightClass} {isWorkDetail ? 'bg-transparent border-border-primary' : 'bg-bg-primary/92 border-border-primary'} border-b border-solid flex items-center select-none w-full z-50 shrink-0 relative backdrop-blur-xl transition-all duration-300" class:generated bind:this={titlebarElement}>
  {#if generated && design?.titlebar}
    <GeneratedTitlebar definition={design.titlebar} theme={$theme} canGoBack={$canGoBack} canGoForward={$canGoForward} {isMaximized} suppressCloseHover={closeHover !== "normal"} updateAvailable={$appUpdate.status === "available" && !!$appUpdate.update} on:action={event => runAction(event.detail)} on:drag={() => void appWindow.startDragging().catch(console.error)} on:failure={() => titlebarFailed = true} />
  {:else}
  <div class="flex h-full min-w-0 flex-1 items-center pr-[132px]">
    {#each sides as side}
      {#if side === "right"}
        <div class="flex h-full min-w-4 flex-1 items-center justify-center cursor-default relative"><slot name="center" /></div>
      {/if}
      <div class="titlebar-actions flex items-center h-full shrink-0 px-1.5" class:titlebar-right={side === "right"}>
        {#if variant === "main"}
          {#each regions[side] as action (action)}
            {#if action === "design"}
              <span class="titlebar-design"><ExtensionAccess /></span>
            {:else if action === "add"}
              <APopover panelClass="left-0" let:close>
                <button data-titlebar-action data-standard-add slot="button" type="button" aria-label={navLabels.gameAdd} use:titlebarTooltipAction={navLabels.gameAdd} class={titlebarIconButtonClass}><div class="i-material-symbols:library-add-outline-rounded text-[18px]" /></button>
                <ImportPopover on:close={() => close(null)} on:startAuto={() => (isOpenImportAutomatically = true)} on:startManual={() => (isOpenImportManually = true)} />
              </APopover>
            {:else if action === "home"}
              <a data-titlebar-action href={isDemoBuild ? "/demo" : "/"} use:link aria-label={navLabels.home} use:titlebarTooltipAction={navLabels.home} class={titlebarIconButtonClass}><div class="i-material-symbols:home-outline-rounded text-[18px]" /></a>
            {:else if action === "help"}
              <a data-titlebar-action href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md" on:click={handleMarkdownClick} target="_blank" rel="noopener noreferrer" aria-label={navLabels.help} use:titlebarTooltipAction={navLabels.help} class={titlebarIconButtonClass + " titlebar-help"}><div class="i-material-symbols:help-outline-rounded text-[18px]" /></a>
            {:else}
              <button data-titlebar-action type="button" aria-label={actionLabel(action)} use:titlebarTooltipAction={actionLabel(action)} class={`${titlebarIconButtonClass} disabled:opacity-30`} class:titlebar-play={action === "companion"} disabled={action === "back" ? !$canGoBack : action === "forward" ? !$canGoForward : false} on:click={() => runAction(action)}>
                <div class="{actionIcon(action)} text-[18px]" />
              </button>
            {/if}
          {/each}
          {#if side === "left"}<UpdateBadge />{/if}
        {/if}
        {#if side === "left"}<slot name="left" />{:else}<slot name="right" />{/if}
      </div>
    {/each}
  </div>

  <!-- window controls -->
  <div class="window-controls absolute top-0 right-0 flex h-full items-start border-l {isWorkDetail ? 'border-border-primary/30' : 'border-border-primary'}">
    <button aria-label="最小化" on:click={minimize} class="w-11 h-full flex items-center justify-center bg-transparent {$theme === 'light' ? 'hover:bg-black/10' : 'hover:bg-bg-tertiary/40'} transition-colors text-text-secondary hover:text-text-primary outline-none border-none focus:outline-none focus-visible:outline-none">
      <div class="i-material-symbols:remove text-lg"></div>
    </button>
    <button aria-label={isMaximized ? "元のサイズに戻す" : "最大化"} on:click={toggleMaximize} class="w-11 h-full flex items-center justify-center bg-transparent {$theme === 'light' ? 'hover:bg-black/10' : 'hover:bg-bg-tertiary/40'} transition-colors text-text-secondary hover:text-text-primary outline-none border-none focus:outline-none focus-visible:outline-none">
      <div class={isMaximized ? "i-material-symbols:filter-none text-[14px]" : "i-material-symbols:check-box-outline-blank text-base"}></div>
    </button>
    <button
      aria-label="閉じる"
      bind:this={closeButton}
      on:click={closeWindow}
      class="w-11 h-full flex items-center justify-center bg-transparent transition-colors text-text-secondary outline-none border-none focus:outline-none focus-visible:outline-none {closeHoverClass}"
    >
      <div class="i-material-symbols:close text-lg"></div>
    </button>
  </div>
  {/if}
</div>

{#if isOpenGeneratedImport}
  <div bind:this={importPanel} use:importPresentation use:dismissTitlebarImport={() => isOpenGeneratedImport = false} class="generated-import" class:invisible={!importPositioned} style:top={`${importTop}px`} style:left={`${importLeft}px`}><ImportPopover on:close={() => isOpenGeneratedImport = false} on:startAuto={() => { isOpenGeneratedImport = false; isOpenImportAutomatically = true; }} on:startManual={() => { isOpenGeneratedImport = false; isOpenImportManually = true; }} /></div>
{/if}

{#if $autoImportProgress.isRunning}
  <div use:titlebarPresentation class="fixed top-10 right-3 z-[60] rounded-md border border-border-primary bg-bg-secondary/95 px-3 py-2 shadow-lg backdrop-blur-sm">
    <div class="flex items-center gap-3">
      <div class="h-4 w-4 rounded-full border-2 border-border-primary border-t-accent-accent animate-spin" />
      <div class="min-w-0">
        <div class="text-[12px] font-medium text-text-primary">
          {$autoImportProgress.message}
        </div>
        {#if $autoImportProgress.total > 0}
          <div class="text-[11px] text-text-tertiary">
            {$autoImportProgress.processed}/{$autoImportProgress.total}
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}

{#if isOpenImportAutomatically}
  <ImportAutomatically bind:isOpen={isOpenImportAutomatically} />
{/if}
{#if isOpenImportManually}
  <ImportManually
    bind:isOpen={isOpenImportManually}
    on:confirm={(e) => importManually(e.detail)}
    on:cancel={() => (isOpenImportManually = false)}
  />
{/if}
{#if isOpenMobileCompanion}
  <QrCode bind:isOpen={isOpenMobileCompanion} />
{/if}
{#if variant === "main"}
  <UpdateDialog getAnchor={updateAnchor} designed={generated} />
{/if}

<style>
  button, a {
    -webkit-user-drag: none;
    user-select: none;
  }
  .titlebar.generated { height: auto; min-height: 36px; max-height: 120px; border: 0; backdrop-filter: none; }
  .titlebar-actions { gap: 4px; }
  .titlebar-design { display: flex; margin-left: 8px; }
  .titlebar-play, .titlebar-help { margin-left: 8px; }
  .generated-import { position: fixed; z-index: 100; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow: auto; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); }
</style>
