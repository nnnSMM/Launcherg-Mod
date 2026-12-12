<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import {
    commandDeleteCollectionElement,
    commandDeleteCollectionElementLogical,
  } from "@/lib/command";
  import type { CollectionElement } from "@/lib/types";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { deleteTab, tabs, selected } from "@/store/tabs";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { showErrorToast } from "@/lib/toast";
  import { tick } from "svelte";

  export let isOpen: boolean;
  export let element: CollectionElement;

  let isDeleting = false;
  let deleteError = "";

  const physicalDelete = async () => {
    if (isDeleting) return;
    isDeleting = true;
    deleteError = "";
    try {
      await commandDeleteCollectionElement(element.id);
      try {
        await sidebarCollectionElements.refetch();
      } catch (error) {
        reportError("game.delete.refresh", error);
        showErrorToast("ゲームは削除されましたが、一覧の更新に失敗しました。再読み込みしてください。");
      }
      deleteTab($tabs[$selected].id);
      isOpen = false;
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
      // Do not close tab, just refresh? Or maybe close tab if it's confusing.
      // If we keep the tab, the refreshed element shows the path-setting state.
      isOpen = false;
    } catch (error) {
      reportError("game.delete.logical", error);
      deleteError = getFriendlyErrorMessage(error, "ゲームを未インストール状態に戻せませんでした");
      showErrorToast(deleteError);
    } finally {
      isDeleting = false;
    }
  };

  let isConfirmingPhysicalDelete = false;
  let actions: HTMLDivElement;

  const setConfirmation = async (confirming: boolean) => {
    if (isDeleting) return;
    deleteError = "";
    isConfirmingPhysicalDelete = confirming;
    await tick();
    // 確認時はキャンセルに、戻るときは元の「完全削除」に戻す。
    if (isOpen) actions?.querySelector<HTMLButtonElement>(".delete-step-focus")?.focus();
  };
</script>

<Modal
  {isOpen}
  on:close={() => {
    if (isDeleting) return;
    isOpen = false;
    isConfirmingPhysicalDelete = false;
    deleteError = "";
  }}
  on:cancel={() => {
    if (isDeleting) return;
    isOpen = false;
    isConfirmingPhysicalDelete = false;
    deleteError = "";
  }}
  title={isConfirmingPhysicalDelete ? "本当に削除しますか？" : "ゲームを削除"}
  withContentPadding={false}
  autofocusCloseButton
  headerClass="border-b-border-warning border-b-opacity-40 "
>
  <div
    class="bg-bg-warning border-b-1px border-solid border-border-warning border-opacity-40 flex gap-2 p-x-4 p-y-5"
  >
    <div
      class="w-6 h-6 shrink-0 i-material-symbols-warning-outline-rounded color-accent-warning"
    />
    <div class="space-y-1 min-w-0">
      <p class="text-body text-text-primary font-bold break-words">{element.gamename}</p>
      {#if isConfirmingPhysicalDelete}
        <div class="text-body text-text-primary font-medium">
          この操作は取り消せません
        </div>
        <div class="text-body2 text-text-primary">
          プレイ履歴、スクリーンショット、設定など、このゲームに関する全てのデータが完全に削除されます。本当によろしいですか？
        </div>
      {:else}
        <div class="text-body text-text-primary font-medium">
          このゲームの削除方法を選択してください
        </div>
        <div class="text-body2 text-text-primary">
          <ul class="list-disc pl-4 space-y-1">
            <li>
              <b>未インストール状態にする</b>:
              起動パスの設定をクリアします。次回プレイするには再度パスの設定が必要です。記録やゲームファイルはそのまま残ります。
            </li>
            <li>
              <b>完全削除</b>:
              ライブラリから完全に削除されます。プレイ履歴も削除されます。
            </li>
          </ul>
        </div>
      {/if}
    </div>
  </div>
  <div bind:this={actions} class="p-4 max-w-full flex flex-col gap-3" slot="footer">
    {#if deleteError}
      <div class="rounded border border-accent-error/50 bg-accent-error/10 p-3 text-body2 text-accent-error" role="alert">
        {deleteError}
      </div>
    {/if}
    {#if isConfirmingPhysicalDelete}
      <Button
        text={isDeleting ? "削除中…" : "はい、完全に削除します"}
        variant="error"
        disabled={isDeleting}
        wrappable
        borderless
        appendClass="w-full justify-center"
        on:click={physicalDelete}
      />
      <Button
        text="キャンセル"
        variant="normal"
        disabled={isDeleting}
        wrappable
        borderless
        appendClass="delete-step-focus w-full justify-center"
        on:click={() => setConfirmation(false)}
      />
    {:else}
      <Button
        text={isDeleting ? "処理中…" : "未インストール状態にする"}
        variant="warning"
        disabled={isDeleting}
        wrappable
        borderless
        appendClass="w-full justify-center"
        on:click={logicalDelete}
      />
      <Button
        text="完全削除"
        variant="error"
        disabled={isDeleting}
        wrappable
        borderless
        appendClass="delete-step-focus w-full justify-center"
        on:click={() => setConfirmation(true)}
      />
    {/if}
  </div>
</Modal>
