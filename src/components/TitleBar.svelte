<script lang="ts">
  import DiscordSettings from "@/components/DiscordSettings.svelte";
  import { discordPresence } from "@/store/discordPresence";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import BrandMark from "@/components/UI/BrandMark.svelte";
  import { onMount } from "svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import tippy, { type Props as TippyOption } from "tippy.js";
  import { link, push, location } from "svelte-spa-router";
  import { isWorkDetailRoute } from "@/lib/routeHelper";
  import { BIG_PICTURE_PATH } from "@/lib/bigPicture";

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
  import { shouldStartTitlebarDrag } from "@/lib/titlebarDrag";

  export let variant: "main" | "screenshot" = "main";
  export let heightClass: string = "h-8";
  const sides = ["left", "right"] as const;
  let isOpenImportPanel = false;
  let titlebarElement: HTMLElement;
  let addButton: HTMLButtonElement | undefined;
  $: { $location; isOpenImportPanel = false; }
  const regions = {
    left: ["home", "sidebar", "back", "forward"],
    right: ["add", "theme", "companion", "big-picture"],
  } as const;
  type TitlebarAction = typeof regions[keyof typeof regions][number];

  const appWindow = getCurrentWindow();
  const isDemoBuild = __PUBLIC_DEMO_BUILD__;
  const presence = !isDemoBuild && variant === "main" ? discordPresence : null;
  let discordOpen = false;
  $: { $location; discordOpen = false; }
  $: discord = $presence?.status;
  $: discordProblem = $presence?.loadFailed || discord?.saveFailed || discord?.recovery ||
    discord?.connection === "clearUnconfirmed" || (discord?.enabled &&
      ["disconnected", "rejected", "settingsUnavailable"].includes(discord.connection));
  $: discordOn = discord?.available && discord.enabled && !discordProblem;
  $: discordConnected = discordOn && discord?.connection === "connected";
  $: discordTooltip = discordProblem ? "Discord連携の状態を確認" : !discord ? "Discord連携"
    : !discord.available ? "Discord連携は利用できません" : discordConnected ? "Discordに接続済み"
    : discordOn ? "Discord連携はオンです" : "Discord連携はオフです";
  const navLabels = {
    back: "\u623b\u308b",
    forward: "\u9032\u3080",
    home: "\u30db\u30fc\u30e0",
    gameAdd: "\u30b2\u30fc\u30e0\u8ffd\u52a0",
    addShort: "\u8ffd\u52a0",
    mobileCompanion: "\u30b3\u30f3\u30c8\u30ed\u30fc\u30e9\u30fc",
    bigPicture: "ビッグピクチャーモード",
    dark: "\u30c0\u30fc\u30af\u30e2\u30fc\u30c9",
    light: "\u30e9\u30a4\u30c8\u30e2\u30fc\u30c9",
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

  $: themeTooltip = ($theme === "dark" ? navLabels.light : navLabels.dark) + "に切り替え";
  $: sidebarTooltip = $showSidebar ? "サイドバーを閉じる" : "サイドバーを開く";

  const titlebarTooltipAction = (node: HTMLElement, label: string) => {
    const tp = tippy(node, {
      content: label,
      placement: "bottom",
      theme: "titlebar",
      arrow: false,
      delay: [320, 50],
      onShow() {
        if (node.matches(':is([data-standard-add], [data-discord])[aria-expanded="true"]')) return false;
      },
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
    const openImport = () => addButton?.click();
    window.addEventListener("launcherg-open-import", openImport);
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
    return () => { cleanup(); window.removeEventListener("launcherg-open-import", openImport); };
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
  function actionLabel(action: TitlebarAction, themeTooltip: string) {
    return ({ sidebar: navLabels.toggleSidebar, back: navLabels.back, forward: navLabels.forward, home: navLabels.home, add: navLabels.gameAdd, companion: navLabels.mobileCompanion, "big-picture": navLabels.bigPicture, theme: themeTooltip })[action];
  }
  const actionIcons = {
    back: "back", forward: "back", companion: "controller", "big-picture": "expand",
  } as const;
  function focusResults({ detail }: CustomEvent<KeyboardEvent>) {
    const result = document.querySelector<HTMLAnchorElement>(".library-page .shelf a");
    if (!result?.getClientRects().length) return;
    detail.preventDefault();
    if (window.matchMedia?.("(max-width: 760px)").matches) showSidebar.set(false);
    result.focus();
  }

  function runAction(action: TitlebarAction) {
    if (action === "home") void push(isDemoBuild ? "/demo" : "/");
    else if (action === "sidebar") showSidebar.update(v => !v);
    else if (action === "back") goBack();
    else if (action === "forward") goForward();
    else if (action === "companion") openMobileCompanion();
    else if (action === "big-picture") void push(BIG_PICTURE_PATH);
    else if (action === "theme") void toggleTheme();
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
          {#if side === "right" && !isDemoBuild}
            <APopover bind:open={discordOpen} focusOptions panelClass="right-0 discord-panel">
              <button slot="button" data-titlebar-action data-discord type="button" aria-label="Discord連携"
                aria-expanded={discordOpen} use:titlebarTooltipAction={discordTooltip}
                class="bar-button discord-button" class:active={discordOn} class:connected={discordConnected}
                class:attention={discordProblem}>
                <span class="i-iconoir-discord" aria-hidden="true"></span>
                <span class="discord-label">Discord</span>
                <span class="status-dot" aria-hidden="true"></span>
              </button>
              <DiscordSettings panel compact />
            </APopover>
          {/if}
          {#each regions[side] as action (action)}
            {#if action === "add"}
              <APopover bind:open={isOpenImportPanel} focusOptions panelClass="right-0 import-panel" let:close>
                <button bind:this={addButton} data-titlebar-action data-standard-add slot="button" type="button"
                  aria-expanded={isOpenImportPanel} aria-label={navLabels.gameAdd} use:titlebarTooltipAction={navLabels.gameAdd} class="bar-button">
                  <LibraryIcon name="add" size={17} />
                  <span class="add-label">ゲームを追加</span>
                  <span class="add-chevron"><LibraryIcon name="down" size={15} /></span>
                </button>
                <ImportPopover on:close={() => close(null)} on:startAuto={() => (isOpenImportAutomatically = true)} on:startManual={() => (isOpenImportManually = true)} />
              </APopover>
            {:else if action === "home"}
              <a data-titlebar-action href={isDemoBuild ? "/demo" : "/"} use:link aria-label={navLabels.home} use:titlebarTooltipAction={navLabels.home} class="wordmark"><BrandMark /><span>Launcherg</span></a>
            {:else}
              <button data-titlebar-action type="button" aria-label={actionLabel(action, themeTooltip)}
                aria-expanded={action === "sidebar" ? $showSidebar : undefined}
                use:titlebarTooltipAction={action === "sidebar" ? sidebarTooltip : actionLabel(action, themeTooltip)}
                class="bar-button" class:reverse={action === "forward"} disabled={action === "back" ? !$canGoBack : action === "forward" ? !$canGoForward : false} on:click={() => runAction(action)}>
                {#if action === "sidebar"}
                  <LibraryIcon name={$showSidebar ? "sidebarClose" : "sidebarOpen"} />
                {:else if action === "theme"}
                  <LibraryIcon name={$theme === "dark" ? "moon" : "sun"} />
                {:else}
                  <LibraryIcon name={actionIcons[action]} />
                {/if}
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
  <div class="window-controls absolute top-0 right-0 flex">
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
  <UpdateDialog designed getAnchor={updateAnchor} />
{/if}

<style>
  button, a {
    -webkit-user-drag: none;
    user-select: none;
  }
  .titlebar-actions { gap: 3px; }
  .bar-button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    background: transparent;
    color: rgb(var(--color-text-secondary));
    transition: color 120ms ease, background-color 120ms ease;
  }
  .bar-button:disabled { opacity: .32; }
  .bar-button:enabled:hover { color: rgb(var(--color-text-primary)); background: rgb(var(--color-bg-tertiary)); }
  .bar-button:enabled:active { background: rgb(var(--color-bg-button-hover)); }
  .bar-button.discord-button {
    width: auto;
    gap: 6px;
    padding-inline: 9px;
    font-size: 13px;
    font-weight: 600;
  }
  .discord-button .i-iconoir-discord { font-size: 20px; }
  .discord-button[aria-expanded="true"] {
    color: var(--highlight, rgb(var(--color-text-link)));
    background: var(--selection, rgba(var(--color-accent-accent), .12));
  }
  .status-dot { width: 7px; height: 7px; border-radius: 50%; background: rgb(var(--color-text-tertiary)); }
  .active .status-dot { background: var(--highlight, rgb(var(--color-text-link))); }
  .connected .status-dot { background: rgb(var(--color-accent-success)); }
  .attention .status-dot { background: rgb(var(--color-accent-warning)); }
  @media(max-width:900px) {
    .bar-button.discord-button { padding: 0; width: 32px; position: relative; }
    .discord-label { display: none; }
    .status-dot {
      position: absolute;
      top: 3px;
      right: 2px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
    }
  }
  .reverse :global(svg) { transform: scaleX(-1); }

  .main-bar { height: 56px; background: rgb(var(--color-bg-secondary)); }
  .window-controls { height: 24px; }
  .main-bar .window-controls { height: 28px; }
  .window-controls button:focus-visible { outline: 2px solid var(--highlight); outline-offset: -3px; }
  .wordmark { display: flex; align-items: center; gap: 8px; padding-inline: 12px 16px; min-height: 34px; border-radius: 8px; color: rgb(var(--color-text-primary)); font: 700 18px Arial, sans-serif; letter-spacing: -.045em; }
  .wordmark :global(svg) { font-size: 24px; color: var(--highlight); }
  .global-search { width: min(90%, 440px); }
  .global-search :global(.group) { height: 36px; background: rgb(var(--color-bg-tertiary),.7); border-radius: 8px; padding-inline: 12px; }
  .global-search :global(input) { font-size: 13px; }
  .global-search :global(input:focus-visible) { outline: none; }
  .global-search :global(input::-webkit-search-cancel-button) { display: none; }
  .global-search :global(input::placeholder), .global-search :global(.group > svg) { color: rgb(var(--color-text-tertiary)); }
  .global-search :global(kbd) { font: 12px/18px monospace; width: 20px; text-align: center; border: 1px solid rgb(var(--color-text-tertiary), .35); color: rgb(var(--color-text-tertiary)); border-radius: 4px; }
  .global-search :global(.group:focus-within) { background: rgb(var(--color-bg-secondary)); border-color: var(--highlight); }
  .bar-button[data-standard-add] {
    width: auto;
    gap: 6px;
    padding-inline: 10px 8px;
    margin-right: 8px;
    color: rgb(var(--color-text-primary));
    background: rgb(var(--color-bg-tertiary));
  }
  .bar-button[data-standard-add]:hover { background: rgb(var(--color-bg-button-hover)); }
  .bar-button[data-standard-add][aria-expanded="true"] { background: var(--selection); color: var(--highlight); }
  .add-label { font-size: 13px; font-weight: 600; }
  .add-chevron { color: rgb(var(--color-text-tertiary)); }
  [aria-expanded="true"] .add-chevron { transform: rotate(180deg); color: inherit; }
  .titlebar-right { padding-right: 14px; }
  @media(max-width:1050px) {
    .wordmark span, .add-label, .add-chevron { display: none; }
    .wordmark { padding-inline: 7px; }
    .bar-button { width: 32px; height: 32px; }
    .bar-button[data-standard-add] { width: 32px; padding: 0; margin: 0; }
    .main-bar .titlebar-actions { gap: 1px; }
  }
  @media(max-width:800px) {
    .main-bar { height: 92px; align-items: flex-start; }
    .main-bar .bar-content { height: 46px; }
    .main-bar .bar-center { position: absolute; top: 46px; left: 0; width: 100%; height: 36px; }
    .global-search { width: calc(100% - 24px); }
    .main-bar .titlebar-right { margin-left: auto; }
    .main-bar .window-controls button { width: 34px; }
    .main-bar .bar-content { padding-right: 102px; }
  }
  @media(max-width:570px) {
    .main-bar .bar-center { width: calc(100% - 141px); }
    .main-bar .titlebar-right { position: absolute; top: 41px; right: 0; height: 46px; padding: 0 9px 0 0; }
    .main-bar .titlebar-right :global(.relative:has([data-standard-add])) { position: fixed; right: 110px; top: 7px; }
  }
  @media(max-width:355px) {
    .wordmark { padding-inline: 2px; }
    .main-bar .titlebar-actions { gap: 0; }
  }
</style>
