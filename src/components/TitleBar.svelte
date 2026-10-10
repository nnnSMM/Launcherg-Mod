<script lang="ts">
  import { onMount } from "svelte";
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
  import QrCode from "@/components/Work/QRCode.svelte";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import ExtensionAccess from "@/components/UI/ExtensionAccess.svelte";

  export let variant: "main" | "screenshot" = "main";
  export let heightClass: string = "h-8";
  export let showNavigation = true;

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

  $: themeButtonLabel = $theme === "dark" ? navLabels.dark : navLabels.light;

  $: titlebarIconButtonClass =
    `h-8 w-8 flex items-center justify-center rounded-md cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-accent bg-transparent border border-transparent text-text-secondary ${
      $theme === "light" ? "hover:bg-black/10" : "hover:bg-bg-tertiary/40"
    } hover:text-text-primary`;
  const titlebarActionButtonClass =
    "h-8 px-3 flex items-center gap-1.5 rounded-md cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-accent bg-accent-primary/12 border border-accent-primary/40 text-text-primary hover:bg-accent-primary/24 text-[12px] font-medium whitespace-nowrap";
  $: titlebarGameAddButtonClass =
    `h-8 w-8 flex items-center justify-center rounded-md cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-accent bg-transparent border border-transparent text-text-secondary ${
      $theme === "light" ? "hover:bg-black/10" : "hover:bg-bg-tertiary/40"
    } hover:text-text-primary`;
  const titlebarDividerClass = "h-5 w-px bg-border-primary/80 mx-1";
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

    return manageAsyncCleanup(
      setup(),
      (error) => reportError("window.resize.listen", error),
    );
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
    console.log("close clicked");
    if (isDemoBuild && variant === "main") {
      push("/landing");
      return;
    }
    await saveMainWindowStateIfNeeded();
    appWindow.close().catch(console.error);
  }

  function startDragging(e: MouseEvent) {
    if (e.buttons === 1) {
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
</script>

<div class="{heightClass} {isWorkDetail ? 'bg-transparent border-border-primary' : 'bg-bg-primary/92 border-border-primary'} border-b border-solid flex items-center select-none w-full z-50 shrink-0 relative backdrop-blur-xl transition-all duration-300">
  <div class="flex h-full min-w-0 flex-1 items-center pr-[132px]">
    <div class="flex items-center h-full gap-1 pl-1.5 pr-2 shrink-0">
      {#if variant === "main" && showNavigation}
        <button
          type="button"
          aria-label={navLabels.toggleSidebar}
          use:titlebarTooltipAction={navLabels.toggleSidebar}
          class={titlebarIconButtonClass}
          on:click={() => showSidebar.update((v) => !v)}
        >
          <div class={$showSidebar ? "i-material-symbols:left-panel-close-outline text-[18px]" : "i-material-symbols:left-panel-open-outline text-[18px]"} />
        </button>
        <button
          type="button"
          aria-label={navLabels.back}
          use:titlebarTooltipAction={navLabels.back}
          class={`${titlebarIconButtonClass} disabled:opacity-30 disabled:pointer-events-none`}
          disabled={!$canGoBack}
          on:click={goBack}
        >
          <div class="i-material-symbols:arrow-back-rounded text-[18px]" />
        </button>
        <button
          type="button"
          aria-label={navLabels.forward}
          use:titlebarTooltipAction={navLabels.forward}
          class={`${titlebarIconButtonClass} disabled:opacity-30 disabled:pointer-events-none`}
          disabled={!$canGoForward}
          on:click={goForward}
        >
          <div class="i-material-symbols:arrow-forward-rounded text-[18px]" />
        </button>
        <a
          href={isDemoBuild ? "/demo" : "/"}
          use:link
          aria-label={navLabels.home}
          use:titlebarTooltipAction={navLabels.home}
          class={titlebarIconButtonClass}
        >
          <div class="i-material-symbols:home-outline-rounded text-[18px]" />
        </a>
        <div class={titlebarDividerClass} />
        <APopover panelClass="left-0" let:close>
          <button
            slot="button"
            type="button"
            aria-label={navLabels.gameAdd}
            use:titlebarTooltipAction={navLabels.gameAdd}
            class={titlebarGameAddButtonClass}
          >
            <div class="i-material-symbols:library-add-outline-rounded text-[18px]" />
          </button>
          <ImportPopover
            on:close={() => close(null)}
            on:startAuto={() => (isOpenImportAutomatically = true)}
            on:startManual={() => (isOpenImportManually = true)}
          />
        </APopover>
        <UpdateBadge />
      {/if}
      <slot name="left" />
    </div>

    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div on:mousedown={startDragging} class="flex h-full min-w-0 flex-1 items-center justify-center cursor-default relative">
      <slot name="center" />
    </div>

    <div class="flex h-full min-w-0 shrink-0 items-center gap-1 px-2">
      {#if variant === "main" && showNavigation}
        <ExtensionAccess />
        <button
          type="button"
          aria-label={navLabels.shortcut}
          use:titlebarTooltipAction={navLabels.shortcut}
          class={titlebarIconButtonClass}
          on:click={openShortcutSettingsTab}
        >
          <div class="i-material-symbols:keyboard-outline-rounded text-[18px]" />
        </button>
        <button
          type="button"
          aria-label={navLabels.mobileCompanion}
          use:titlebarTooltipAction={navLabels.mobileCompanion}
          class={titlebarIconButtonClass}
          on:click={openMobileCompanion}
        >
          <div class="i-material-symbols:sports-esports-outline-rounded text-[18px]" />
        </button>
        <button
          type="button"
          aria-label={navLabels.bigPicture}
          use:titlebarTooltipAction={navLabels.bigPicture}
          class={titlebarIconButtonClass}
          on:click={() => push(BIG_PICTURE_PATH)}
        >
          <div class="i-material-symbols:fullscreen-rounded text-[18px]" />
        </button>
        <button
          type="button"
          aria-label={themeButtonLabel}
          use:titlebarTooltipAction={themeButtonLabel}
          class={titlebarIconButtonClass}
          on:click={toggleTheme}
        >
          <div
            class={`${$theme === "dark"
              ? "i-material-symbols:dark-mode-outline-rounded"
              : "i-material-symbols:light-mode-outline-rounded"} text-[18px]`}
          />
        </button>
        <button
          type="button"
          aria-label={navLabels.stats}
          use:titlebarTooltipAction={navLabels.stats}
          class={titlebarIconButtonClass}
          on:click={openStatsTab}
        >
          <div class="i-material-symbols-bar-chart-rounded text-[18px]" />
        </button>
        <button
          type="button"
          aria-label={navLabels.bulkEdit}
          use:titlebarTooltipAction={navLabels.bulkEdit}
          class={titlebarIconButtonClass}
          on:click={openSettingsTab}
        >
          <div class="i-material-symbols:fact-check-outline-rounded text-[18px]" />
        </button>
        <a
          href="https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md"
          target="_blank"
          rel="noopener noreferrer"
          aria-label={navLabels.help}
          use:titlebarTooltipAction={navLabels.help}
          class={titlebarIconButtonClass}
        >
          <div class="i-material-symbols:help-outline-rounded text-[18px]" />
        </a>
      {/if}
      <slot name="right" />
    </div>
  </div>

  <!-- window controls -->
  <div class="absolute top-0 right-0 flex {heightClass} items-start border-l {isWorkDetail ? 'border-border-primary/30' : 'border-border-primary'}">
    <button aria-label="最小化" on:click={minimize} class="w-11 {heightClass} flex items-center justify-center bg-transparent {$theme === 'light' ? 'hover:bg-black/10' : 'hover:bg-bg-tertiary/40'} transition-colors text-text-secondary hover:text-text-primary outline-none border-none focus:outline-none focus-visible:outline-none">
      <div class="i-material-symbols:remove text-lg"></div>
    </button>
    <button aria-label={isMaximized ? "元のサイズに戻す" : "最大化"} on:click={toggleMaximize} class="w-11 {heightClass} flex items-center justify-center bg-transparent {$theme === 'light' ? 'hover:bg-black/10' : 'hover:bg-bg-tertiary/40'} transition-colors text-text-secondary hover:text-text-primary outline-none border-none focus:outline-none focus-visible:outline-none">
      <div class={isMaximized ? "i-material-symbols:filter-none text-[14px]" : "i-material-symbols:check-box-outline-blank text-base"}></div>
    </button>
    <button aria-label="閉じる" on:click={closeWindow} class="w-11 {heightClass} flex items-center justify-center bg-transparent {$theme === 'light' ? 'hover:bg-black/10' : 'hover:bg-bg-tertiary/40'} transition-colors text-text-secondary hover:text-accent-error outline-none border-none focus:outline-none focus-visible:outline-none">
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
  <UpdateDialog />
{/if}

<style>
  button, a {
    -webkit-user-drag: none;
    user-select: none;
  }
</style>
