<script lang="ts">
  import { onDestroy, tick } from "svelte";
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

  window.addEventListener("pointerdown", handlePointerDown, true);
  window.addEventListener("resize", positionPanel);
  window.addEventListener("scroll", positionPanel, true);

  onDestroy(() => {
    window.removeEventListener("pointerdown", handlePointerDown, true);
    window.removeEventListener("resize", positionPanel);
    window.removeEventListener("scroll", positionPanel, true);
  });
</script>

{#if $appUpdate.isDialogOpen && updateInfo}
  <div
    data-design-dialog
    bind:this={panelElement}
    use:presentation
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
        <div class="text-body2 font-medium text-text-primary">更新があります</div>
      </div>
    </div>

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

    <div class="mt-3 grid grid-cols-2 gap-2">
      <Button
        appendClass="update-demo"
        text="demoで試す"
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
  .update-dialog.designed { width: 322px; border-radius: 12px; padding: 16px; background: rgb(var(--color-bg-secondary)); }
  .designed .update-icon { background: rgb(var(--color-accent-primary)); color: white; }
  .designed .update-progress { background: rgb(var(--color-accent-accent)); }
  .designed :global(.update-demo), .designed :global(.update-install:disabled) { background: rgb(var(--color-bg-tertiary)); border-color: var(--color-border-primary); color: rgb(var(--color-text-primary)); }
  .designed :global(.update-install:not(:disabled)) { background: rgb(var(--color-accent-primary)); border-color: rgb(var(--color-accent-primary)); color: white; }
  .designed :global(.update-demo:hover), .designed :global(.update-install:not(:disabled):hover) { border-color: rgb(var(--color-accent-accent)); }
  .designed :global(.update-demo > div:first-child), .designed :global(.update-install > div:first-child) { color: inherit; }
</style>
