<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import type { TrackingSession } from "@/lib/command";
  import { reportError } from "@/lib/errors";
  import { showErrorToast } from "@/lib/toast";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { cancelDmmWait } from "@/store/startProcessMap";
  import { trackingState } from "@/store/trackingState";

  $: waiting = $trackingState?.sessions.filter(
    session => session.phase === "discovering" && session.canCancelDmmWait,
  ) ?? [];
  let pending = new Set<string>();

  async function cancel(session: TrackingSession) {
    if (pending.has(session.sessionId)) return;
    pending = pending.add(session.sessionId);
    try {
      await cancelDmmWait(session);
    } catch (error) {
      reportError("game.cancelDmmWait", error);
      showErrorToast("起動待ちを解除できませんでした。もう一度お試しください。");
    } finally {
      pending.delete(session.sessionId);
      pending = new Set(pending);
    }
  }
</script>

{#if waiting.length}
  <aside aria-label="DMMの起動待ち">
    {#each waiting as session (session.sessionId)}
      {@const title = $sidebarCollectionElements.find(game => game.id === session.gameId)?.gamename || `作品 #${session.gameId}`}
      <div class="wait">
        <span class="i-material-symbols-progress-activity animate-spin" aria-hidden="true" />
        <div class="min-w-0 flex-1" role="status">
          <strong class="block truncate" title={title}>{title}</strong>
          <p>DMMでゲームの起動を待っています</p>
        </div>
        <Button text="待機をキャンセル" ariaLabel={`${title}の起動待ちをキャンセル`}
          disabled={pending.has(session.sessionId)} on:click={() => void cancel(session)} />
      </div>
    {/each}
  </aside>
{/if}

<style>
  aside {
    position: fixed;
    z-index: 45;
    bottom: 20px;
    right: 20px;
    width: min(440px, calc(100vw - 40px));
    max-height: 45vh;
    overflow-y: auto;
    border: 1px solid var(--color-border-primary);
    border-radius: 12px;
    background: rgb(var(--color-bg-secondary));
    color: rgb(var(--color-text-primary));
    box-shadow: 0 8px 28px rgb(0 0 0 / 22%);
  }
  .wait { display: flex; align-items: center; gap: 12px; padding: 14px 16px; font-size: 14px; }
  .wait + .wait { border-top: 1px solid var(--color-border-primary); }
  span { font-size: 20px; color: rgb(var(--color-text-link)); flex: none; }
  p { margin-top: 2px; font-size: 12px; color: rgb(var(--color-text-secondary)); }
</style>
