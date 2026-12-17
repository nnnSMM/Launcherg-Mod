<script lang="ts">
  import { tick } from "svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import Button from "@/components/UI/Button.svelte";
  import { appUpdate } from "@/store/update";
  import { nativePresentation } from "@/lib/nativePresentation";

  export let getAnchor: () => HTMLElement | null | undefined = () => null;
  export let designed = false;

  let panelElement: HTMLDivElement | null = null;
  let positioned = false;
  let top = 0;
  let left = 0;

  const presentation = (node: HTMLElement) => nativePresentation(getAnchor() ?? undefined)(node);
  const positionPanel = async () => {
    await tick();
    if (!$appUpdate.isDialogOpen || !panelElement) return;
    const anchor = getAnchor();
    if (!anchor || anchor.hidden || !anchor.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    left = Math.max(margin, Math.min(rect.left, window.innerWidth - panelElement.offsetWidth - margin));
    top = Math.min(rect.bottom + 8, Math.max(margin, window.innerHeight - panelElement.offsetHeight - margin));
    positioned = true;
  };
  $: if ($appUpdate.isDialogOpen && $appUpdate.update && panelElement) { getAnchor; void positionPanel(); }
  $: if (!$appUpdate.isDialogOpen) positioned = false;

  $: updateInfo = $appUpdate.update;
  $: isInstalling =
    $appUpdate.status === "installing" || $appUpdate.status === "installed";

  $: title = $appUpdate.status === "installed" ? "更新完了" : isInstalling ? "アップデート中" : "更新があります";
  $: percent = typeof $appUpdate.installProgress === "number" ? Math.round($appUpdate.installProgress * 100) : null;

  const handlePointerDown = (event: PointerEvent) => {
    if (!$appUpdate.isDialogOpen) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Node)) {
      return;
    }
    if (panelElement?.contains(target)) {
      return;
    }
    if (event.composedPath().some(node => node instanceof Element && node.matches('[data-update-badge], [data-titlebar-action="update"]'))) {
      return;
    }
    appUpdate.closeDialog();
  };

  function install() {
    // The action buttons are disabled while installing. Keep Escape and Tab in the dialog.
    panelElement?.querySelector<HTMLButtonElement>(".close")?.focus({ preventScroll: true });
    void appUpdate.installUpdate();
  }

  function dismiss() {
    appUpdate.closeDialog();
    getAnchor()?.focus({ preventScroll: true });
  }

  function watchDialog(node: HTMLDivElement) {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Tab") {
        const buttons = node.querySelectorAll("button:enabled");
        if (event.target === buttons[event.shiftKey ? 0 : buttons.length - 1]) {
          if (event.shiftKey) event.preventDefault();
          dismiss();
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    };
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(positionPanel) : null;
    observer?.observe(node);
    node.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, true);
    void positionPanel().then(async () => {
      await tick();
      if (node.isConnected && positioned) node.querySelector("button")?.focus({ preventScroll: true });
    });
    return {
      destroy() {
        observer?.disconnect();
        node.removeEventListener("keydown", onKey);
        window.removeEventListener("pointerdown", handlePointerDown, true);
        window.removeEventListener("resize", positionPanel);
        window.removeEventListener("scroll", positionPanel, true);
      },
    };
  }
</script>

{#if $appUpdate.isDialogOpen && updateInfo}
  <div
    data-design-dialog
    bind:this={panelElement}
    use:presentation
    use:watchDialog
    role="dialog"
    aria-labelledby="update-title"
    class:designed
    class:invisible={!positioned}
    style:top={`${top}px`}
    style:left={`${left}px`}
    class="update-dialog fixed z-[70] max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto"
  >
    <header>
      <div class="update-icon">
        <LibraryIcon name={$appUpdate.status === "installed" ? "check" : "update"} size={24} />
      </div>
      <div class="min-w-0">
        <h2 id="update-title">{title}</h2>
        {#if updateInfo.displayVersion || updateInfo.version}
          <div class="version">
            {#if updateInfo.currentDisplayVersion || updateInfo.currentVersion}
              <span>{updateInfo.currentDisplayVersion || updateInfo.currentVersion}</span>
              <LibraryIcon name="back" size={14} />
            {/if}
            <strong>{updateInfo.displayVersion || updateInfo.version}</strong>
          </div>
        {/if}
      </div>
      <button class="close" type="button" aria-label="閉じる" on:click={dismiss}><LibraryIcon name="close" size={20} /></button>
    </header>

    {#if $appUpdate.installMessage}
      <div class="install">
        <div class="message">
          <span role="status">{$appUpdate.installMessage}</span>
          {#if percent !== null}<strong>{percent}%</strong>{/if}
        </div>
        {#if percent !== null}
          <div class="track" role="progressbar" aria-label="更新の進捗" aria-valuenow={percent}>
            <div class="update-progress" style:width={percent + "%"}></div>
          </div>
        {/if}
      </div>
    {/if}
    {#if $appUpdate.error}
      <div class="error" role="alert">{$appUpdate.error}</div>
    {/if}
    {#if !updateInfo.canInstall && !isInstalling}
      <p class="hint">デモではアップデートを実行できません。</p>
    {/if}
    <div class="update-buttons">
      <Button
        appendClass="update-demo"
        text="デモで試す"
        rightIcon="i-material-symbols-open-in-new-rounded"
        disabled={isInstalling}
        on:click={() => appUpdate.openDemoPage()}
      />
      <Button
        appendClass="update-install"
        text={isInstalling ? title : "アップデート"}
        variant="primary"
        leftIcon={isInstalling ? "" : "i-material-symbols-download-rounded"}
        disabled={isInstalling || !updateInfo.canInstall}
        on:click={install}
      />
    </div>
  </div>
{/if}

<style>
  .update-dialog {
    width: 368px;
    padding: 18px;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
    border-radius: 12px;
    border: 1px solid var(--color-border-primary);
    color: rgb(var(--color-text-primary));
    background: rgb(var(--color-bg-secondary));
    font-variant-numeric: tabular-nums;
  }
  header, .version, .message { display: flex; align-items: center; gap: 12px; }
  .update-icon, .close { display: grid; place-items: center; flex: none; }
  .update-icon {
    width: 42px;
    height: 42px;
    border-radius: 11px;
    color: var(--highlight, rgb(var(--color-text-link)));
    background: var(--selection, rgba(var(--color-accent-primary), .16));
  }
  h2 { font-size: 16px; font-weight: 650; line-height: 1.4; }
  .version { margin-top: 3px; gap: 7px; font-size: 12px; color: rgb(var(--color-text-tertiary)); }
  .version :global(svg) { transform: rotate(180deg); }
  strong { font-weight: 600; color: var(--highlight, rgb(var(--color-text-link))); }
  .close {
    width: 32px;
    height: 32px;
    margin: -4px -4px 0 auto;
    align-self: flex-start;
    border-radius: 8px;
    background: transparent;
    color: rgb(var(--color-text-tertiary));
  }
  .close:hover { color: rgb(var(--color-text-primary)); background: rgb(var(--color-bg-tertiary)); }
  .hint, .error, .install { margin-top: 14px; line-height: 1.6; font-size: 12px; }
  .hint { color: rgb(var(--color-text-tertiary)); }
  .error { background: rgba(var(--color-accent-error), .1); padding: 10px 12px; border-radius: 8px; }
  .message { justify-content: space-between; }
  .track { margin-top: 7px; height: 6px; border-radius: 3px; background: rgb(var(--color-bg-tertiary)); }
  .update-progress { height: 100%; border-radius: inherit; background: var(--highlight, rgb(var(--color-accent-primary))); }
  .update-buttons { display: grid; grid-template-columns: 1fr 1.15fr; gap: 10px; margin-top: 18px; }
  .update-buttons :global(button) { min-height: 38px; justify-content: center; border-radius: 8px; }
  .update-buttons :global(button > div) { color: inherit; }
  .update-buttons :global(.update-demo), .update-buttons :global(button:disabled) {
    background: rgb(var(--color-bg-tertiary));
    border-color: transparent;
    color: rgb(var(--color-text-primary));
  }
  .update-buttons :global(button:disabled) { color: rgb(var(--color-text-tertiary)); cursor: default; }
  .update-buttons :global(.update-demo:enabled:hover) { background: rgb(var(--color-bg-button-hover)); }
  @media (max-width: 360px) {
    .update-dialog { padding: 14px; }
    .update-buttons { grid-template-columns: 1fr; }
  }
</style>
