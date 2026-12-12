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
    aria-label="更新があります"
    class:designed
    class:invisible={!positioned}
    style:top={`${top}px`}
    style:left={`${left}px`}
    class="update-dialog fixed z-[70] w-72 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto rounded-md border border-solid border-border-primary bg-bg-primary p-3 shadow-lg"
  >
    <div class="flex items-center gap-3">
      <div class="update-icon h-8 w-8 flex shrink-0 items-center justify-center rounded-full bg-[#0284c7] text-white">
        <div class="i-material-symbols-system-update-alt-rounded text-lg" />
      </div>
      <div class="min-w-0">
        <div class="update-title">更新があります</div>
        {#if updateInfo.displayVersion || updateInfo.version}
          <div class="version">
            {#if updateInfo.currentDisplayVersion || updateInfo.currentVersion}
              {updateInfo.currentDisplayVersion || updateInfo.currentVersion} <LibraryIcon name="next" size={14} />
            {/if}
            {updateInfo.displayVersion || updateInfo.version}
          </div>
        {/if}
      </div>
      <button class="close" type="button" aria-label="閉じる" on:click={dismiss}><LibraryIcon name="close" /></button>
    </div>
    {#if updateInfo.highlights?.length}
      <ul>{#each updateInfo.highlights as note}<li>{note}</li>{/each}</ul>
    {/if}

    {#if $appUpdate.installMessage}
      <div class="mt-3 rounded border border-solid border-border-primary bg-bg-secondary p-2">
        <div class="text-caption text-text-primary">
          {$appUpdate.installMessage}
        </div>
        {#if $appUpdate.installProgress !== null}
          <div class="mt-2 h-1.5 overflow-hidden rounded bg-bg-tertiary">
            <div
              class="update-progress h-full bg-[#0284c7] transition-all"
              style="width: {Math.round($appUpdate.installProgress * 100)}%;"
            />
          </div>
        {/if}
      </div>
    {/if}

    {#if $appUpdate.error}
      <div class="mt-3 rounded border border-solid border-accent-error bg-bg-secondary p-2 text-caption text-accent-error">
        {$appUpdate.error}
      </div>
    {/if}

    {#if !updateInfo.canInstall && !isInstalling}
      <p class="hint">デモではアップデートを実行できません。</p>
    {/if}
    <div class="update-buttons mt-3 grid grid-cols-2 gap-2">
      <Button
        appendClass="update-demo"
        text="デモで試す"
        leftIcon="i-material-symbols-open-in-new-rounded"
        disabled={isInstalling}
        on:click={() => appUpdate.openDemoPage()}
      />
      <Button
        appendClass="update-install"
        text="アップデート"
        variant="primary"
        leftIcon="i-material-symbols-download-rounded"
        disabled={isInstalling || !updateInfo.canInstall}
        tooltip={!updateInfo.canInstall
          ? { content: "demo または mock では実行できません。" }
          : undefined}
        on:click={() => appUpdate.installUpdate()}
      />
    </div>
  </div>
{/if}

<style>
  .update-dialog { overscroll-behavior: contain; overflow-wrap: anywhere; color: rgb(var(--color-text-primary)); }
  .update-title { font-size: 15px; font-weight: 650; }
  .version, .hint { color: rgb(var(--color-text-tertiary)); font-size: 12px; }
  .version { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 3px; }
  .hint { margin-top: 12px; line-height: 1.6; }
  .close { margin-left: auto; display: grid; place-items: center; flex: none; color: rgb(var(--color-text-secondary)); width: 32px; height: 32px; background: transparent; border-radius: 7px; }
  .close:hover { background: rgb(var(--color-bg-tertiary)); }
  ul { margin-top: 14px; padding: 12px 0 0 18px; border-top: 1px solid var(--color-border-primary); font-size: 13px; line-height: 1.6; list-style: disc; }
  li + li { margin-top: 4px; }
  .update-buttons :global(button) { min-height: 36px; justify-content: center; border-radius: 7px; }
  .update-buttons :global(button:disabled) { opacity: .62; }
  @media (max-width: 334px) { .update-buttons { grid-template-columns: 1fr; } }
  .update-dialog.designed { width: 350px; border-radius: 12px; padding: 16px; background: rgb(var(--color-bg-secondary)); }
  .designed .update-icon { background: var(--selection, rgb(var(--color-accent-primary))); color: var(--highlight, white); border-radius: 8px; }
  .designed .update-progress { background: rgb(var(--color-accent-accent)); }
  .designed :global(.update-demo), .designed :global(.update-install:disabled) { background: rgb(var(--color-bg-tertiary)); border-color: var(--color-border-primary); color: rgb(var(--color-text-primary)); }
  .designed :global(.update-install:not(:disabled)) { background: rgb(var(--color-accent-primary)); border-color: rgb(var(--color-accent-primary)); color: white; }
  .designed :global(.update-demo:hover), .designed :global(.update-install:not(:disabled):hover) { border-color: rgb(var(--color-accent-accent)); }
  .designed :global(.update-demo > div:first-child), .designed :global(.update-install > div:first-child) { color: inherit; }
</style>
