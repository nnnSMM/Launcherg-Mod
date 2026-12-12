<script lang="ts">
  import { onMount, tick } from "svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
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
  import SearchInput from "@/components/Sidebar/SearchInput.svelte";
  import { query } from "@/store/query";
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
  import QrCode from "@/components/Work/QRCode.svelte";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { dismissTitlebarImport } from "@/lib/titlebarImportDismiss";
  import { shouldStartTitlebarDrag } from "@/lib/titlebarDrag";
  import { handleExternalLink, handleMarkdownClick } from "@/lib/utils";

  export let variant: "main" | "screenshot" = "main";
  export let heightClass: string = "h-8";
  const sides = ["left", "right"] as const;
  let isOpenImportPanel = false;
  let titlebarElement: HTMLElement;
  let importTop = 48;
  let importLeft = 16;
  let importPanel: HTMLElement | null = null;
  let importPositioned = false;
  $: { $location; isOpenImportPanel = false; }
  const regions = {
    left: ["home", "sidebar", "back", "forward"],
    right: ["add", "stats", "play-status", "shortcuts", "theme", "companion", "big-picture", "help"],
  } as const;
  type TitlebarAction = typeof regions[keyof typeof regions][number];

  const sidebarActions = new Set<TitlebarAction>(["stats", "play-status", "shortcuts", "help"]);

  function visibleActions(actions: readonly TitlebarAction[], showTools: boolean) {
    return actions.filter(action => showTools || !sidebarActions.has(action));
  }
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

  let innerWidth = 1024;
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
    window.addEventListener("resize", positionImportPanel);
    window.addEventListener("scroll", positionImportPanel, true);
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
    return () => { cleanup(); window.removeEventListener("launcherg-open-import", openImport); window.removeEventListener("resize", positionImportPanel); window.removeEventListener("scroll", positionImportPanel, true); };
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
    if (shouldStartTitlebarDrag(e, titlebarElement)) {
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
    return titlebarElement?.querySelector<HTMLElement>('[data-update-badge]');
  }
  function importAnchor() {
    return titlebarElement?.querySelector<HTMLElement>('[data-standard-add]');
  }
  async function positionImportPanel() {
    await tick();
    const anchor = importAnchor();
    if (!isOpenImportPanel || !importPanel || !anchor || anchor.hidden || !anchor.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    importLeft = Math.max(8, Math.min(rect.left, window.innerWidth - importPanel.offsetWidth - 8));
    importTop = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - importPanel.offsetHeight - 8));
    importPositioned = true;
  }
  $: if (isOpenImportPanel && importPanel) void positionImportPanel();
  $: if (!isOpenImportPanel) importPositioned = false;
  function actionLabel(action: TitlebarAction, themeButtonLabel: string) {
    return ({ sidebar: navLabels.toggleSidebar, back: navLabels.back, forward: navLabels.forward, home: navLabels.home, add: navLabels.gameAdd, shortcuts: navLabels.shortcut, companion: navLabels.mobileCompanion, "big-picture": navLabels.bigPicture, theme: themeButtonLabel, stats: navLabels.stats, "play-status": navLabels.bulkEdit, help: navLabels.help })[action];
  }
  function actionIcon(action: TitlebarAction, sidebarVisible: boolean, mode: AppTheme) {
    return ({ sidebar: sidebarVisible ? "i-material-symbols:left-panel-close-outline" : "i-material-symbols:left-panel-open-outline", back: "i-material-symbols:arrow-back-rounded", forward: "i-material-symbols:arrow-forward-rounded", home: "i-material-symbols:home-outline-rounded", add: "i-material-symbols:library-add-outline-rounded", shortcuts: "i-material-symbols:keyboard-outline-rounded", companion: "i-material-symbols:sports-esports-outline-rounded", "big-picture": "i-material-symbols:fullscreen-rounded", theme: mode === "dark" ? "i-material-symbols:dark-mode-outline-rounded" : "i-material-symbols:light-mode-outline-rounded", stats: "i-material-symbols-bar-chart-rounded", "play-status": "i-material-symbols:fact-check-outline-rounded", help: "i-material-symbols:help-outline-rounded" })[action];
  }
  function focusResults({ detail }: CustomEvent<KeyboardEvent>) {
    const result = document.querySelector<HTMLAnchorElement>(".library-page .shelf a");
    if (!result?.getClientRects().length) return;
    detail.preventDefault();
    if (window.matchMedia?.("(max-width: 760px)").matches) showSidebar.set(false);
    result.focus();
  }

  function runAction(action: TitlebarAction) {
    if (action === "add") {
      isOpenImportPanel = !isOpenImportPanel;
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

<svelte:window bind:innerWidth on:pointermove={resumeCloseHover} />

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div on:mousedown={startDragging} class="titlebar {heightClass} {isWorkDetail ? 'bg-transparent border-border-primary' : 'bg-bg-primary/92 border-border-primary'} border-b border-solid flex items-center select-none w-full z-50 shrink-0 relative backdrop-blur-xl transition-all duration-300" class:main-bar={variant === "main"} bind:this={titlebarElement}>
  <div class="bar-content flex h-full min-w-0 flex-1 items-center pr-[132px]">
    {#each sides as side}
      {#if side === "right"}
        <div class="bar-center flex h-full min-w-4 flex-1 items-center justify-center cursor-default relative">{#if variant === "main"}
          <div class="global-search">
            <SearchInput globalSearch bind:value={$query} placeholder={innerWidth < 380 ? "ゲームを検索" : "タイトル・ブランドで検索"} ariaLabel="タイトル・ブランドで検索"
              on:results={focusResults}
              showSubmit={!["/", "/demo", "/settings/play-status"].includes($location)}
              on:submit={() => { if ($location !== "/settings/play-status") runAction("home"); }} />
          </div>
        {/if}<slot name="center" /></div>
      {/if}
      <div class="titlebar-actions flex items-center h-full shrink-0 px-1.5" class:titlebar-right={side === "right"}>
        {#if variant === "main"}
          {#each visibleActions(regions[side], !$showSidebar && innerWidth > 570) as action (action)}
            {#if action === "add"}
              <APopover focusOptions panelClass="right-0" let:close>
                <button data-titlebar-action data-standard-add slot="button" type="button" aria-label={navLabels.gameAdd} use:titlebarTooltipAction={navLabels.gameAdd} class={titlebarIconButtonClass}><div class="i-material-symbols:add-rounded text-[18px]" /><span class="add-label">ゲームを追加</span></button>
                <ImportPopover on:close={() => close(null)} on:startAuto={() => (isOpenImportAutomatically = true)} on:startManual={() => (isOpenImportManually = true)} />
              </APopover>
            {:else if action === "home"}
              <a data-titlebar-action href={isDemoBuild ? "/demo" : "/"} use:link aria-label={navLabels.home} use:titlebarTooltipAction={navLabels.home} class="wordmark"><svg viewBox="0 0 26 24" width="26" height="24" aria-hidden="true"><path fill="currentColor" d="M1 21 10 3h6L7 21zm9 0 6-12h6l-6 12zm9 0 3-6h4l-3 6z"/></svg><span>Launcherg</span></a>
            {:else if action === "help"}
              <a data-titlebar-action href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md" on:click={handleMarkdownClick} target="_blank" rel="noopener noreferrer" aria-label={navLabels.help} use:titlebarTooltipAction={navLabels.help} class={titlebarIconButtonClass + " titlebar-help"}><div class="i-material-symbols:help-outline-rounded text-[18px]" /></a>
            {:else}
              <button data-titlebar-action type="button" aria-label={actionLabel(action, themeButtonLabel)} use:titlebarTooltipAction={actionLabel(action, themeButtonLabel)} class={`${titlebarIconButtonClass} disabled:opacity-30`} class:titlebar-play={action === "companion"} disabled={action === "back" ? !$canGoBack : action === "forward" ? !$canGoForward : false} on:click={() => runAction(action)}>
                <div class="{actionIcon(action, $showSidebar, $theme)} text-[18px]" />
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
</div>

{#if isOpenImportPanel}
  <div bind:this={importPanel} use:dismissTitlebarImport={() => isOpenImportPanel = false} class="import-panel" class:invisible={!importPositioned} style:top={`${importTop}px`} style:left={`${importLeft}px`}><ImportPopover on:close={() => isOpenImportPanel = false} on:startAuto={() => { isOpenImportPanel = false; isOpenImportAutomatically = true; }} on:startManual={() => { isOpenImportPanel = false; isOpenImportManually = true; }} /></div>
{/if}

{#if $autoImportProgress.isRunning}
  <div class="fixed top-10 right-3 z-[60] rounded-md border border-border-primary bg-bg-secondary/95 px-3 py-2 shadow-lg backdrop-blur-sm">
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
  <UpdateDialog getAnchor={updateAnchor} />
{/if}

<style>
  button, a {
    -webkit-user-drag: none;
    user-select: none;
  }
  .titlebar-actions { gap: 4px; }
  .titlebar-play, .titlebar-help { margin-left: 8px; }
  .import-panel { position: fixed; z-index: 100; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow: auto; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); }

  .main-bar { height: 56px; background: rgb(var(--color-bg-secondary)); }
  .wordmark { display: flex; align-items: center; gap: 8px; padding-inline: 14px 24px; color: rgb(var(--color-text-primary)); font: 700 18px Arial, sans-serif; letter-spacing: -.045em; }
  .wordmark svg { color: var(--highlight); }
  .global-search { width: min(80%, 440px); }
  .global-search :global(.group) { height: 36px; background: rgb(var(--color-bg-tertiary),.7); border-radius: 8px; padding-inline: 12px; }
  .global-search :global(input) { font-size: 13px; }
  .global-search :global(input:focus-visible) { outline: none; }
  .global-search :global(input::-webkit-search-cancel-button) { display: none; }
  .global-search :global(input::placeholder), .global-search :global(.group > svg) { color: rgb(var(--color-text-tertiary)); }
  .global-search :global(kbd) { font: 12px/18px monospace; width: 20px; text-align: center; border: 1px solid rgb(var(--color-text-tertiary), .35); color: rgb(var(--color-text-tertiary)); border-radius: 4px; }
  .global-search :global(.group:focus-within) { border-color: var(--highlight); }
  [data-standard-add] { width: auto; padding-inline: 11px; gap: 5px; border-radius: 7px; margin-right: 8px; background: rgb(var(--color-bg-tertiary)); color: rgb(var(--color-text-primary)); }
  [data-standard-add]:hover { background: rgb(var(--color-bg-button-hover)); }
  .add-label { font-size: 12px; font-weight: 600; }
  .titlebar-right { padding-right: 14px; }
  @media(max-width:1050px) {
    .wordmark span, .add-label { display: none; }
    .wordmark { padding-inline: 7px; }
    [data-standard-add] { width: 32px; padding: 0; margin: 0; }
    .main-bar .titlebar-actions { gap: 1px; }
    .titlebar-play,.titlebar-help { margin: 0; }
  }
  @media(max-width:800px) {
    .main-bar { height: 92px; align-items: flex-start; }
    .main-bar .bar-content,.main-bar .window-controls { height: 46px; }
    .main-bar .bar-center { position: absolute; top: 46px; left: 0; width: 100%; height: 36px; }
    .global-search { width: calc(100% - 24px); }
    .main-bar .titlebar-right { margin-left: auto; }
    .main-bar .window-controls button { width: 34px; }
    .main-bar .bar-content { padding-right: 102px; }
  }
  @media(max-width:570px) {
    .main-bar .bar-center { width: calc(100% - 108px); }
    .main-bar .titlebar-right { position: absolute; top: 41px; right: 0; height: 46px; padding: 0 9px 0 0; }
    .main-bar .titlebar-right :global(.relative:has([data-standard-add])) { position: fixed; right: 116px; top: 7px; }
  }
</style>
