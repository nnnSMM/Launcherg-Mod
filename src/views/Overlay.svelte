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
  <span class="pause-mark" aria-hidden="true"></span>
  <span class="text-center">計測を一時停止中</span>
</div>

<style>
  .pause-overlay {
    position: fixed;
    inset: 2px 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 9px;
    border: 1px solid rgb(255 255 255 / 18%);
    border-radius: 999px;
    background: rgb(22 26 35 / 92%);
    color: #f7f8fb;
    font: 600 13px/1.3 "Yu Gothic UI", "Meiryo", sans-serif;
    letter-spacing: .035em;
    white-space: nowrap;
    user-select: none;
    pointer-events: none;
    transition: opacity 150ms ease-out;
  }

  .pause-mark {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #ffce73;
    color: #382408;
  }

  .pause-mark::before,
  .pause-mark::after {
    content: "";
    width: 2.5px;
    height: 8px;
    border-radius: 1px;
    background: currentColor;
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
