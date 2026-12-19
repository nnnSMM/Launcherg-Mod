<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import {
    commandDeleteCollectionElement,
    commandDeleteCollectionElementLogical,
  } from "@/lib/command";
  import type { CollectionElement } from "@/lib/types";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { deleteTab, tabs } from "@/store/tabs";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { showErrorToast } from "@/lib/toast";
  import { tick } from "svelte";

  export let isOpen: boolean;
  export let element: CollectionElement;

  let isDeleting = false;
  let deleteError = "";
  let confirmation: { id: number; pointerTime: number } | undefined;
  $: isConfirmingPhysicalDelete = confirmation?.id === element.id;

  const physicalDelete = async (event: MouseEvent) => {
    if (isDeleting || confirmation?.id !== element.id) return;
    // 画面の切り替わりで確定ボタンがポインターの下に来ても、連打では削除しない。
    if (event.detail > 0 && event.timeStamp - confirmation.pointerTime < 500) return;
    isDeleting = true;
    deleteError = "";
    const tabId = $tabs.find(tab => tab.type === "works" && tab.workId === element.id)?.id;
    try {
      await commandDeleteCollectionElement(element.id);
      try {
        await sidebarCollectionElements.refetch();
      } catch (error) {
        reportError("game.delete.refresh", error);
        showErrorToast("ゲームは削除されましたが、一覧の更新に失敗しました。再読み込みしてください。");
      }
      if (tabId !== undefined) deleteTab(tabId);
      isOpen = false;
      confirmation = undefined;
    } catch (error) {
      reportError("game.delete.physical", error);
      deleteError = getFriendlyErrorMessage(error, "ゲームの完全削除に失敗しました");
      showErrorToast(deleteError);
    } finally {
      isDeleting = false;
    }
  };

  const logicalDelete = async () => {
    if (isDeleting) return;
    isDeleting = true;
    deleteError = "";
    try {
      await commandDeleteCollectionElementLogical(element.id);
      try {
        await sidebarCollectionElements.refetch();
      } catch (error) {
        reportError("game.delete.logical.refresh", error);
        showErrorToast("設定は解除されましたが、一覧の更新に失敗しました。再読み込みしてください。");
      }
      isOpen = false;
    } catch (error) {
      reportError("game.delete.logical", error);
      deleteError = getFriendlyErrorMessage(error, "ゲームを未インストール状態に戻せませんでした");
      showErrorToast(deleteError);
    } finally {
      isDeleting = false;
    }
  };

  let actions: HTMLDivElement;
  let deleteChoice: HTMLButtonElement;

  const setConfirmation = async (event?: MouseEvent) => {
    if (isDeleting) return;
    deleteError = "";
    confirmation = event
      ? { id: element.id, pointerTime: event.detail ? event.timeStamp : -Infinity }
      : undefined;
    await tick();
    if (!isOpen) return;
    if (isConfirmingPhysicalDelete) actions?.querySelector<HTMLButtonElement>(".delete-step-focus")?.focus();
    else deleteChoice?.focus();
  };

  const close = () => {
    if (isDeleting) return;
    isOpen = false;
    confirmation = undefined;
    deleteError = "";
  };
</script>

<Modal
  {isOpen}
  on:close={close}
  on:cancel={close}
  title={isConfirmingPhysicalDelete ? "完全に削除しますか？" : "ライブラリから削除"}
  maxWidth="max-w-128"
  autofocusCloseButton
  withFooter={isConfirmingPhysicalDelete}
>
  <div class="removal" aria-busy={isDeleting}>
    <h3>{element.gamename}</h3>
    {#if isConfirmingPhysicalDelete}
      <p>登録情報、プレイ履歴、スクリーンショットを削除します。<br />ゲーム本体は残ります。</p>
      <p class="warning">
        <span class="w-5 h-5 i-material-symbols-warning-outline-rounded" aria-hidden="true"></span>
        この操作は取り消せません。
      </p>
    {:else}
      <p>どちらを選んでもゲーム本体は残ります。</p>
      <div class="choices">
        <button
          type="button"
          class="choice"
          disabled={isDeleting || !(element.exePath || element.lnkPath)}
          aria-label="未インストール状態にする"
          aria-describedby="unlink-description"
          on:click={logicalDelete}
        >
          <span class="w-5 h-5 i-material-symbols-link-off-rounded" aria-hidden="true"></span>
          <strong>{isDeleting ? "処理中…" : "未インストール状態にする"}</strong>
          <span class="description" id="unlink-description">
            {element.exePath || element.lnkPath
              ? "起動先の設定だけを解除し、登録と記録を残します。"
              : "すでに未インストール状態です。"}
          </span>
        </button>
        <button
          bind:this={deleteChoice}
          type="button"
          class="choice danger"
          disabled={isDeleting}
          aria-label="完全削除"
          aria-describedby="remove-description"
          on:click={setConfirmation}
        >
          <span class="w-5 h-5 i-material-symbols-delete-outline-rounded" aria-hidden="true"></span>
          <strong>完全削除</strong>
          <span class="description" id="remove-description">登録とプレイ履歴、スクリーンショットを削除します。</span>
          <span class="next w-5 h-5 i-material-symbols-chevron-right-rounded" aria-hidden="true"></span>
        </button>
      </div>
    {/if}
    {#if deleteError}
      <p role="alert" class="warning">{deleteError}</p>
    {/if}
  </div>
  <div bind:this={actions} slot="footer" class="modal-actions flex justify-end gap-2 flex-wrap border-t border-border-primary">
    <Button
      text="キャンセル"
      disabled={isDeleting}
      borderless
      appendClass="delete-step-focus"
      on:click={() => setConfirmation()}
    />
    <Button
      text={isDeleting ? "削除中…" : "完全に削除"}
      variant="error"
      borderless
      disabled={isDeleting}
      on:click={physicalDelete}
    />
  </div>
</Modal>

<style>
  .removal {
    --danger-text: color-mix(in srgb, rgb(var(--color-accent-error)) 78%, rgb(var(--color-text-primary)));
    color: rgb(var(--color-text-primary));
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  h3 { font-size: 16px; font-weight: 650; margin-bottom: 5px; }
  p { color: rgb(var(--color-text-secondary)); }
  .choices { display: grid; gap: 8px; margin-top: 18px; }
  .choice {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    gap: 3px 11px;
    align-items: center;
    padding: 13px;
    background: transparent;
    border: 1px solid var(--color-border-primary);
    text-align: left;
    transition: background-color 120ms ease-out;
  }
  .choice:disabled { color: rgb(var(--color-text-tertiary)); cursor: default; }
  .choice:enabled:hover { background: rgb(var(--color-bg-tertiary)); }
  .choice strong { font-weight: 600; }
  .description { grid-column: 2 / -1; font-size: 13px; color: rgb(var(--color-text-tertiary)); }
  .danger .description { grid-column-end: 3; }
  .next { grid-column: 3; grid-row: 1 / 3; color: rgb(var(--color-text-tertiary)); }
  .warning, .danger { color: var(--danger-text); }
  .danger:enabled:hover { background: rgba(var(--color-accent-error), .07); }
  .warning { display: flex; gap: 7px; align-items: center; margin-top: 14px; font-weight: 600; }
  .warning span { flex-shrink: 0; }
  .modal-actions { padding: 14px var(--dialog-space, 16px); }
  @media (prefers-reduced-motion: reduce) { .choice { transition: none; } }
</style>
