<script lang="ts">
  import { createEventDispatcher, onDestroy, tick } from "svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import Button from "@/components/UI/Button.svelte";
  import { updateDmmShortcut } from "@/lib/dmmShortcut";

  export let gameId: number;
  export let gameName: string | undefined = undefined;

  const dispatch = createEventDispatcher<{ close: void }>();
  let disposed = false;
  let busy = false;
  let saved = false;
  let message = "";
  let footer: HTMLDivElement;
  onDestroy(() => { disposed = true; });

  async function update(manual: boolean) {
    if (busy || saved) return;
    busy = true;
    message = "";
    const result = await updateDmmShortcut(gameId, manual, () => disposed);
    if (disposed) return;
    busy = false;
    saved = result?.saved === true;
    message = result?.message ?? "";
    await tick();
    if (!disposed) footer.querySelector<HTMLButtonElement>(saved || manual ? "button" : "button:last-child")?.focus();
  }
</script>

<Modal
  isOpen
  title={saved ? "DMM公式ショートカットを保存しました" : "DMM公式ショートカットが必要です"}
  maxWidth="max-w-128"
  autofocusCloseButton
  on:close={() => dispatch("close")}
>
  <div class="dmm-shortcut-guide">
    <h3>{gameName || `作品 #${gameId}`}</h3>
    {#if saved}
      <p role="status">「プレイ」を押すと、DMM GAMES PLAYER経由で起動します。</p>
    {:else}
      <p>公式ショートカットを確認できなかったため、起動を中止しました。</p>
      <ol>
        <li>DMM GAMES PLAYERで<strong>「マイゲーム」</strong>を開きます。</li>
        <li>作品の<strong>「︙」</strong>から<strong>「ショートカット作成」</strong>を選びます。</li>
        <li>この画面に戻り、<strong>「再検索」</strong>を押します。</li>
      </ol>
      <p class="hint" role="status" class:failed={!!message}>
        {message || "すでに作成している場合は「手動で指定」から .url を選べます。"}
      </p>
    {/if}
  </div>
  <div slot="footer" class="modal-actions flex justify-end p-4 border-t-1px border-solid border-border-primary">
    <div class="flex gap-2" bind:this={footer}>
      {#if saved}
        <Button text="完了" variant="success" on:click={() => dispatch("close")} />
      {:else}
        <Button text="手動で指定" leftIcon="i-material-symbols-folder-open-outline-rounded"
          disabled={busy} on:click={() => update(true)} />
        <Button text={busy ? "確認中…" : "再検索"} variant="success" leftIcon="i-material-symbols-search-rounded"
          disabled={busy} on:click={() => update(false)} />
      {/if}
    </div>
  </div>
</Modal>

<style>
  .dmm-shortcut-guide { color: rgb(var(--color-text-secondary)); font-size: 14px; line-height: 1.65; overflow-wrap: anywhere; }
  h3, strong { color: rgb(var(--color-text-primary)); font-weight: 600; }
  h3 { font-size: 16px; margin-bottom: 4px; }
  ol { display: grid; gap: 12px; margin: 18px 0; padding: 0; list-style: none; counter-reset: step; }
  li { position: relative; padding-left: 34px; counter-increment: step; }
  li::before {
    content: counter(step);
    position: absolute;
    left: 0;
    width: 23px;
    line-height: 23px;
    text-align: center;
    font-size: 13px;
    font-weight: 650;
    border-radius: 50%;
    background: rgba(var(--color-text-link), .12);
    color: rgb(var(--color-text-link));
  }
  .hint { font-size: 13px; color: rgb(var(--color-text-tertiary)); }
  .failed { color: rgb(var(--color-accent-error)); }
</style>
