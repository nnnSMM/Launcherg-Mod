<script lang="ts">
  import { onMount } from "svelte";
  import { Channel, invoke } from "@tauri-apps/api/core";
  import { reportError } from "@/lib/errors";

  let faded = false;

  onMount(() => {
    const channel = new Channel<boolean>();
    channel.onmessage = (near) => { faded = near; };
    void invoke("connect_pause_indicator", { channel }).catch((error) => {
      reportError("pause.indicator.connect", error);
    });
    return () => { channel.onmessage = () => {}; };
  });
</script>

<div class="pause-overlay" class:faded role="status">
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <rect x="2" y="2" width="4" height="12" rx="1" />
    <rect x="10" y="2" width="4" height="12" rx="1" />
  </svg>
  <span class="text-center">計測を一時停止中</span>
</div>

<style>
  .pause-overlay {
    position: fixed;
    inset: 3px 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 1px solid rgb(255 255 255 / 16%);
    border-radius: 999px;
    background: rgb(24 29 39 / 92%);
    color: #f1f4f9;
    font: 600 13px/1.3 "Yu Gothic UI", "Meiryo", sans-serif;
    letter-spacing: .035em;
    white-space: nowrap;
    user-select: none;
    pointer-events: none;
    transition: opacity 150ms ease-out;
  }

  .pause-overlay.faded {
    opacity: .1;
    transition-duration: 60ms;
  }

  :global(html[data-theme="light"]) .pause-overlay {
    background: rgb(255 255 255 / 94%);
    border-color: rgb(24 32 48 / 18%);
    color: #242939;
  }

  @media (prefers-reduced-motion: reduce) {
    .pause-overlay, .pause-overlay.faded { transition: none; }
  }
</style>
