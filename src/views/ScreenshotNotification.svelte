<script lang="ts">
  import { onMount } from "svelte";
  import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { reportError } from "@/lib/errors";

  const win = getCurrentWindow();
  const reusable = win.label?.startsWith("screenshot_notification_");
  let filePath = "";
  let screenshotUrl: string | null = null;
  let visible = !reusable;
  let didImageFail = false;
  let isClosing = false;
  let autoCloseTimer: number | null = null;
  let closeTimer: number | null = null;
  let disposed = false;

  const closeAfterFade = () => {
    if (isClosing) return;
    isClosing = true;
    visible = false;
    if (autoCloseTimer !== null) {
      window.clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    const preview = filePath;
    closeTimer = window.setTimeout(() => {
      closeTimer = null;
      const closing = reusable
        ? invoke("dismiss_screenshot_notification", { preview })
        : win.close();
      void closing.catch((error) => {
        if (disposed || preview !== filePath) return;
        reportError("screenshot.notification.close", error);
        isClosing = false;
        visible = true;
      });
    }, 40);
  };

  const show = (path: string) => {
    if (disposed) return;
    if (autoCloseTimer !== null) window.clearTimeout(autoCloseTimer);
    if (closeTimer !== null) window.clearTimeout(closeTimer);
    closeTimer = null;
    filePath = path;
    screenshotUrl = path ? convertFileSrc(path) : null;
    didImageFail = false;
    isClosing = false;
    visible = true;
    autoCloseTimer = window.setTimeout(() => {
      autoCloseTimer = null;
      closeAfterFade();
    }, 3600);
  };

  onMount(() => {
    if (reusable) {
      const channel = new Channel<string>();
      channel.onmessage = show;
      void invoke("connect_screenshot_notification", { channel }).catch((error) => {
        if (!disposed) reportError("screenshot.notification.connect", error);
      });
    } else {
      show(new URLSearchParams(window.location.search).get("path") ?? "");
    }
    return () => {
      disposed = true;
      if (autoCloseTimer !== null) {
        window.clearTimeout(autoCloseTimer);
      }
      if (closeTimer !== null) {
        window.clearTimeout(closeTimer);
      }
    };
  });
</script>

<main class="h-full w-full overflow-hidden p-1 font-sans desktop-shell select-none">
  {#if visible}
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <button
      type="button"
      tabindex="-1"
      class="notification-shell"
      on:click={closeAfterFade}
      aria-label="スクリーンショット保存通知を閉じる"
    >
      <div class="preview-frame">
        {#if screenshotUrl && !didImageFail}
          <img
            src={screenshotUrl}
            alt=""
            class="preview-image"
            on:error={() => {
              didImageFail = true;
            }}
          />
        {:else}
          <div class="preview-placeholder"><span class="i-material-symbols-check-rounded text-2xl" aria-hidden="true" /></div>
        {/if}
      </div>
      <div class="min-w-0 flex-1 text-left">
        <div class="caption">スクリーンショットを保存しました</div>
      </div>
    </button>
  {/if}
</main>

<style>
  .notification-shell {
    display: flex;
    width: 100%;
    height: 100%;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--color-border-primary);
    border-radius: 10px;
    background: rgb(var(--color-bg-secondary));
    box-shadow:
      0 2px 6px rgba(10, 25, 50, 0.2),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
    padding: 7px;
    color: rgb(var(--color-text-primary));
    outline: none;

  }

  .preview-frame {
    width: 84px;
    height: 52px;
    flex: 0 0 auto;
    overflow: hidden;
    border-radius: 5px;
    background: #05070a;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
  }

  :global(html[data-theme="light"]) .preview-frame {
    background: var(--selection);
    box-shadow: inset 0 0 0 1px var(--color-border-primary);
  }

  :global(html[data-theme="light"]) .preview-placeholder { color: var(--highlight); }

  .preview-image {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .preview-placeholder {
    display: flex;
    width: 100%;
    height: 100%;
    align-items: center;
    justify-content: center;
    color: rgba(255, 255, 255, 0.36);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0;
  }

  .caption {
    white-space: normal;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0;
    line-height: 1.3;
  }
</style>
